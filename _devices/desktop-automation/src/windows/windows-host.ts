import { type ChildProcess, spawn } from "node:child_process";
import { errorMessage } from "@intentic/base/errors";
import { parseJsonWith } from "@intentic/base/json";
import { z } from "zod";
import { environment } from "../run.js";
import { DesktopError } from "../types.js";

/* PERSISTENT WINDOWS AUTOMATION HOST.
   One hidden powershell.exe stays alive for the process's life and answers single-line UTF-8 JSON requests over
   stdin/stdout, compiling Win32 interop once at startup and UI Automation lazily on first accessibility call.
   Without this, every click, key press, window list and element read spawned powershell.exe and invoked csc.exe
   twice via Add-Type (~800–2,000 ms per action vs ~2–15 ms on a warm host).

   Rules kept:
   - Zero screen capture (BitBlt/CopyFromScreen) in PowerShell; Windows screenshots stay exclusively in win-launcher.
   - No Invoke-Expression on requests: every operation dispatches by explicit op name and reads agent text as JSON data.
   - Runs on PowerShell's main STA thread so Clipboard and SendKeys work without cross-thread marshaling.
   - C# 5 / Windows PowerShell 5.1 compatible throughout. */

// The first start compiles the helper below. A busy PC takes its time over that, and one stopped halfway begins from nothing.
const START_TIMEOUT_MS = 30_000;
const HOST_TIMEOUT_MS = 15_000;

// C# 5 core helper: DPI awareness, Win32 pointer/keyboard input, native EnumWindows with PID->ProcessName caching,
// foreground session detection and window focus retry loop. Zero GDI screen capture.
const CORE_CS = `
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class IntenticHost {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  public delegate bool EnumWindowsProc(IntPtr h, IntPtr l);

  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr value);
  [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vKey);
  [DllImport("user32.dll")] static extern void mouse_event(uint dwFlags, uint dx, uint dy, int dwData, IntPtr dwExtraInfo);
  [DllImport("user32.dll")] static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, IntPtr dwExtraInfo);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindowsProc callback, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int InternalGetWindowText(IntPtr h, StringBuilder text, int length);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint processId);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint from, uint to, bool attach);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll", EntryPoint = "SystemParametersInfoW")] static extern bool ReadSetting(uint action, uint param, ref uint value, uint notify);
  [DllImport("user32.dll", EntryPoint = "SystemParametersInfoW")] static extern bool WriteSetting(uint action, uint param, IntPtr value, uint notify);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();

  const uint KEYEVENTF_KEYUP = 0x0002;
  const int SW_RESTORE = 9;
  const uint SPI_GETFOREGROUNDLOCKTIMEOUT = 0x2000;
  const uint SPI_SETFOREGROUNDLOCKTIMEOUT = 0x2001;
  const uint SPIF_SENDCHANGE = 0x0002;
  const byte VK_MENU = 0x12;

  public static void InitDpi() {
    try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch (Exception) { }
  }

  public static string Esc(string s) {
    if (s == null) return "null";
    StringBuilder b = new StringBuilder(s.Length + 2);
    b.Append('"');
    for (int i = 0; i < s.Length; i++) {
      char c = s[i];
      if (c == '"') b.Append("\\\\\\"");
      else if (c == '\\\\') b.Append("\\\\\\\\");
      else if (c < 0x20 || c > 0x7e) b.AppendFormat("\\\\u{0:x4}", (int)c);
      else b.Append(c);
    }
    return b.Append('"').ToString();
  }

  public static string FrameJson() {
    int left = GetSystemMetrics(76);
    int top = GetSystemMetrics(77);
    int width = GetSystemMetrics(78);
    int height = GetSystemMetrics(79);
    return string.Format("{{\\"width\\":{0},\\"height\\":{1},\\"x\\":{2},\\"y\\":{3}}}", width, height, left, top);
  }

  // How long the person at the screen is waited for while they hold a mouse button: a press in the middle of theirs is
  // lost, and a move pulls what they drag away from them.
  const int PERSON_MS = 3000;

  static bool PersonHolds() {
    return (GetAsyncKeyState(1) & 0x8000) != 0 || (GetAsyncKeyState(2) & 0x8000) != 0 || (GetAsyncKeyState(4) & 0x8000) != 0;
  }

  // What the pointer does, four numbers a step: 0 move x y, 1 mouse_event flag data and what undoes it, 2 key code (1 down,
  // 0 up), 3 rest ms. All of it runs here, so that it is finished when whoever asked is gone, and what is down is let go of
  // when a step fails.
  public static string Pointer(int[] steps, bool addOrigin) {
    bool lettingGo = true;
    for (int i = 0; i + 3 < steps.Length; i += 4) lettingGo = lettingGo && (steps[i] == 1 && steps[i + 3] == 0 || steps[i] == 2 && steps[i + 2] == 0);
    Stopwatch waited = Stopwatch.StartNew();
    while (!lettingGo && PersonHolds()) {
      if (waited.ElapsedMilliseconds >= PERSON_MS) return "held";
      Thread.Sleep(10);
    }
    int ox = addOrigin ? GetSystemMetrics(76) : 0;
    int oy = addOrigin ? GetSystemMetrics(77) : 0;
    List<int[]> down = new List<int[]>();
    try {
      for (int i = 0; i + 3 < steps.Length; i += 4) {
        int a = steps[i + 1], b = steps[i + 2], c = steps[i + 3];
        switch (steps[i]) {
          case 0: SetCursorPos(a + ox, b + oy); break;
          case 1:
            mouse_event((uint)a, 0, 0, b, IntPtr.Zero);
            down.RemoveAll(delegate(int[] one) { return one[0] == 1 && one[1] == a; });
            if (c != 0) down.Add(new int[] { 1, c });
            break;
          case 2:
            keybd_event((byte)a, 0, b == 1 ? 0 : KEYEVENTF_KEYUP, IntPtr.Zero);
            down.RemoveAll(delegate(int[] one) { return one[0] == 2 && one[1] == a; });
            if (b == 1) down.Add(new int[] { 2, a });
            break;
          case 3: Thread.Sleep(a); break;
        }
      }
    } finally {
      for (int i = down.Count - 1; i >= 0; i--) {
        if (down[i][0] == 1) mouse_event((uint)down[i][1], 0, 0, 0, IntPtr.Zero);
        else keybd_event((byte)down[i][1], 0, KEYEVENTF_KEYUP, IntPtr.Zero);
      }
    }
    return "done";
  }

  [StructLayout(LayoutKind.Sequential)]
  struct POINTER_INFO {
    public uint pointerType, pointerId, frameId, pointerFlags;
    public IntPtr sourceDevice, hwndTarget;
    public int px, py, hx, hy, rx, ry, rhx, rhy;
    public uint dwTime, historyCount;
    public int inputData;
    public uint dwKeyStates;
    public ulong performanceCount;
    public int buttonChangeType;
  }
  [StructLayout(LayoutKind.Sequential)]
  struct POINTER_TOUCH_INFO {
    public POINTER_INFO pointerInfo;
    public uint touchFlags, touchMask;
    public RECT rcContact, rcContactRaw;
    public uint orientation, pressure;
  }
  [DllImport("user32.dll", SetLastError = true)] static extern bool InitializeTouchInjection(uint maxCount, uint mode);
  [DllImport("user32.dll", SetLastError = true)] static extern bool InjectTouchInput(uint count, [MarshalAs(UnmanagedType.LPArray), In] POINTER_TOUCH_INFO[] contacts);

  const uint PT_TOUCH = 2;
  const uint TOUCH_DOWN = 0x10000 | 0x2 | 0x4;
  const uint TOUCH_MOVED = 0x20000 | 0x2 | 0x4;
  const uint TOUCH_UP = 0x40000;
  static bool touchReady;

  static void Fingers(int[] steps, int at, int count, uint flags, int ox, int oy) {
    POINTER_TOUCH_INFO[] all = new POINTER_TOUCH_INFO[count];
    for (int f = 0; f < count; f++) {
      int x = steps[at + 2 * f] + ox, y = steps[at + 2 * f + 1] + oy;
      all[f].pointerInfo.pointerType = PT_TOUCH;
      all[f].pointerInfo.pointerId = (uint)f;
      all[f].pointerInfo.pointerFlags = flags;
      all[f].pointerInfo.px = x;
      all[f].pointerInfo.py = y;
      all[f].touchMask = 1;
      all[f].rcContact.Left = x - 2;
      all[f].rcContact.Right = x + 2;
      all[f].rcContact.Top = y - 2;
      all[f].rcContact.Bottom = y + 2;
    }
    if (!InjectTouchInput((uint)count, all)) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
  }

  // Fingers down the steps of a path, \`count\` places a step and \`stepMs\` from one to the next: down at the first, up at the last.
  public static void Touch(int[] steps, int count, int stepMs, bool addOrigin) {
    if (!touchReady) {
      if (!InitializeTouchInjection(10, 3)) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
      touchReady = true;
    }
    int ox = addOrigin ? GetSystemMetrics(76) : 0;
    int oy = addOrigin ? GetSystemMetrics(77) : 0;
    int last = 0;
    Fingers(steps, 0, count, TOUCH_DOWN, ox, oy);
    try {
      for (int at = 2 * count; at + 2 * count <= steps.Length; at += 2 * count) {
        Thread.Sleep(stepMs);
        Fingers(steps, at, count, TOUCH_MOVED, ox, oy);
        last = at;
      }
    } finally {
      Fingers(steps, last, count, TOUCH_UP, ox, oy);
    }
  }

  public static void KeyChord(int[] modifiers, int key) {
    int held = 0;
    try {
      for (int i = 0; i < modifiers.Length; i++) {
        keybd_event((byte)modifiers[i], 0, 0, IntPtr.Zero);
        held++;
      }
      keybd_event((byte)key, 0, 0, IntPtr.Zero);
      Thread.Sleep(20);
      keybd_event((byte)key, 0, KEYEVENTF_KEYUP, IntPtr.Zero);
    } finally {
      for (int i = held - 1; i >= 0; i--) {
        keybd_event((byte)modifiers[i], 0, KEYEVENTF_KEYUP, IntPtr.Zero);
      }
    }
  }

  static string ProcessNameOf(uint pid, Dictionary<uint, string> cache) {
    string name;
    if (cache.TryGetValue(pid, out name)) return name;
    name = "";
    try {
      using (Process p = Process.GetProcessById((int)pid)) {
        name = p.ProcessName ?? "";
      }
    } catch (Exception) { }
    cache[pid] = name;
    return name;
  }

  public static string ListWindowsJson() {
    IntPtr fg = GetForegroundWindow();
    int left = GetSystemMetrics(76);
    int top = GetSystemMetrics(77);
    StringBuilder outBuf = new StringBuilder("[");
    StringBuilder text = new StringBuilder(1024);
    Dictionary<uint, string> procNames = new Dictionary<uint, string>();
    int count = 0;
    EnumWindows(delegate(IntPtr h, IntPtr unused) {
      if (!IsWindowVisible(h)) return true;
      text.Length = 0;
      InternalGetWindowText(h, text, text.Capacity);
      if (text.Length == 0) return true;
      uint pid = 0;
      GetWindowThreadProcessId(h, out pid);
      string app = ProcessNameOf(pid, procNames);
      RECT r;
      GetWindowRect(h, out r);
      if (count > 0) outBuf.Append(',');
      outBuf.Append("{\\"id\\":\\"").Append(h.ToInt64()).Append("\\",\\"title\\":");
      outBuf.Append(Esc(text.ToString()));
      outBuf.Append(",\\"app\\":").Append(Esc(app));
      outBuf.Append(",\\"x\\":").Append(r.Left - left);
      outBuf.Append(",\\"y\\":").Append(r.Top - top);
      outBuf.Append(",\\"width\\":").Append(r.Right - r.Left);
      outBuf.Append(",\\"height\\":").Append(r.Bottom - r.Top);
      outBuf.Append(",\\"focused\\":").Append(h == fg ? "true" : "false");
      outBuf.Append(",\\"pid\\":").Append((int)pid).Append('}');
      count++;
      return true;
    }, IntPtr.Zero);
    return outBuf.Append(']').ToString();
  }

  public static string SessionJson() {
    IntPtr fg = GetForegroundWindow();
    string id = "0";
    string title = "";
    string app = "";
    if (fg != IntPtr.Zero) {
      id = fg.ToInt64().ToString();
      StringBuilder text = new StringBuilder(1024);
      InternalGetWindowText(fg, text, text.Capacity);
      title = text.ToString();
      uint owner = 0;
      GetWindowThreadProcessId(fg, out owner);
      try {
        using (Process p = Process.GetProcessById((int)owner)) {
          app = p.ProcessName ?? "";
        }
      } catch (Exception) { }
    }
    int mine = 0;
    using (Process self = Process.GetCurrentProcess()) { mine = self.SessionId; }
    bool locked = false;
    try {
      Process[] logon = Process.GetProcessesByName("LogonUI");
      for (int i = 0; i < logon.Length; i++) {
        try {
          if (logon[i].SessionId == mine) locked = true;
        } catch (Exception) { }
        logon[i].Dispose();
      }
    } catch (Exception) { }
    return string.Format("{{\\"locked\\":{0},\\"id\\":{1},\\"title\\":{2},\\"app\\":{3}}}", locked ? "true" : "false", Esc(id), Esc(title), Esc(app));
  }

  public static string FocusWindow(long hwnd, int attempts, int polls, int pollMs) {
    IntPtr h = new IntPtr(hwnd);
    if (IsIconic(h)) ShowWindow(h, SW_RESTORE);
    uint lockTimeout = 0;
    bool armed = ReadSetting(SPI_GETFOREGROUNDLOCKTIMEOUT, 0, ref lockTimeout, 0);
    if (armed) WriteSetting(SPI_SETFOREGROUNDLOCKTIMEOUT, 0, IntPtr.Zero, SPIF_SENDCHANGE);
    try {
      for (int attempt = 0; attempt < attempts; attempt++) {
        if (GetForegroundWindow() == h) break;
        uint ignored = 0;
        uint mine = GetCurrentThreadId();
        uint q1 = GetWindowThreadProcessId(GetForegroundWindow(), out ignored);
        uint q2 = GetWindowThreadProcessId(h, out ignored);
        bool a1 = q1 != 0 && q1 != mine;
        bool a2 = q2 != 0 && q2 != mine && q2 != q1;
        if (a1) AttachThreadInput(mine, q1, true);
        if (a2) AttachThreadInput(mine, q2, true);
        try {
          keybd_event(VK_MENU, 0, KEYEVENTF_KEYUP, IntPtr.Zero);
          BringWindowToTop(h);
          SetForegroundWindow(h);
        } finally {
          if (a2) AttachThreadInput(mine, q2, false);
          if (a1) AttachThreadInput(mine, q1, false);
        }
        for (int poll = 0; poll < polls; poll++) {
          if (GetForegroundWindow() == h) break;
          Thread.Sleep(pollMs);
        }
      }
    } finally {
      if (armed) WriteSetting(SPI_SETFOREGROUNDLOCKTIMEOUT, 0, new IntPtr((long)lockTimeout), SPIF_SENDCHANGE);
    }
    return GetForegroundWindow() == h ? "focused" : "refused";
  }
}
`;

// C# 5 UI Automation helper, compiled lazily on first accessibility call. Hoists virtual-screen origin once per tree
// and appends every element straight into one StringBuilder (avoiding 5,000 P/Invokes and 2,500 intermediate builders).
const UIA_CS = `
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Automation;

public static class IntenticUia {
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);

  static readonly AutomationProperty[] Props = new AutomationProperty[] {
    AutomationElement.NameProperty, AutomationElement.ControlTypeProperty, AutomationElement.BoundingRectangleProperty,
    AutomationElement.IsEnabledProperty, AutomationElement.HasKeyboardFocusProperty, AutomationElement.IsOffscreenProperty,
    AutomationElement.RuntimeIdProperty, AutomationElement.IsKeyboardFocusableProperty,
    AutomationElement.IsInvokePatternAvailableProperty, AutomationElement.IsValuePatternAvailableProperty,
    AutomationElement.IsTogglePatternAvailableProperty, AutomationElement.IsExpandCollapsePatternAvailableProperty,
    AutomationElement.IsSelectionItemPatternAvailableProperty, ValuePattern.ValueProperty, ValuePattern.IsReadOnlyProperty,
    TogglePattern.ToggleStateProperty
  };

  static void AppendEsc(StringBuilder b, string s) {
    if (s == null) { b.Append("null"); return; }
    int limit = s.Length > 200 ? 200 : s.Length;
    b.Append('"');
    for (int i = 0; i < limit; i++) {
      char c = s[i];
      if (c == '"') b.Append("\\\\\\"");
      else if (c == '\\\\') b.Append("\\\\\\\\");
      else if (c < 0x20 || c > 0x7e) b.AppendFormat("\\\\u{0:x4}", (int)c);
      else b.Append(c);
    }
    if (s.Length > 200) b.Append("\\\\u2026");
    b.Append('"');
  }

  static CacheRequest Request(TreeScope scope, AutomationElementMode mode) {
    CacheRequest request = new CacheRequest();
    request.TreeScope = scope;
    request.TreeFilter = Automation.ControlViewCondition;
    request.AutomationElementMode = mode;
    foreach (AutomationProperty p in Props) request.Add(p);
    return request;
  }

  static bool Flag(AutomationElement e, AutomationProperty p) {
    object v = e.GetCachedPropertyValue(p, true);
    return v is bool && (bool)v;
  }

  static void AppendRecord(StringBuilder b, AutomationElement e, int depth, int left, int top) {
    object name = e.GetCachedPropertyValue(AutomationElement.NameProperty, true);
    ControlType type = e.GetCachedPropertyValue(AutomationElement.ControlTypeProperty, true) as ControlType;
    object rect = e.GetCachedPropertyValue(AutomationElement.BoundingRectangleProperty, true);
    int[] rid = e.GetCachedPropertyValue(AutomationElement.RuntimeIdProperty, true) as int[];
    object value = e.GetCachedPropertyValue(ValuePattern.ValueProperty, true);
    object toggle = e.GetCachedPropertyValue(TogglePattern.ToggleStateProperty, true);
    b.Append("{\\"id\\":");
    AppendEsc(b, rid == null ? "" : string.Join(".", rid));
    b.Append(",\\"type\\":");
    AppendEsc(b, type == null ? "" : type.ProgrammaticName);
    b.Append(",\\"name\\":");
    AppendEsc(b, name as string ?? "");
    if (value is string) { b.Append(",\\"value\\":"); AppendEsc(b, (string)value); }
    else if (toggle is ToggleState) { b.Append(",\\"value\\":"); AppendEsc(b, toggle.ToString()); }
    if (rect is System.Windows.Rect && !((System.Windows.Rect)rect).IsEmpty && !double.IsInfinity(((System.Windows.Rect)rect).X)) {
      System.Windows.Rect r = (System.Windows.Rect)rect;
      b.Append(",\\"x\\":").Append((int)Math.Round(r.X) - left);
      b.Append(",\\"y\\":").Append((int)Math.Round(r.Y) - top);
      b.Append(",\\"width\\":").Append((int)Math.Round(r.Width));
      b.Append(",\\"height\\":").Append((int)Math.Round(r.Height));
    }
    b.Append(",\\"enabled\\":").Append(Flag(e, AutomationElement.IsEnabledProperty) ? "true" : "false");
    b.Append(",\\"focused\\":").Append(Flag(e, AutomationElement.HasKeyboardFocusProperty) ? "true" : "false");
    b.Append(",\\"offscreen\\":").Append(Flag(e, AutomationElement.IsOffscreenProperty) ? "true" : "false");
    b.Append(",\\"focusable\\":").Append(Flag(e, AutomationElement.IsKeyboardFocusableProperty) ? "true" : "false");
    b.Append(",\\"invoke\\":").Append(Flag(e, AutomationElement.IsInvokePatternAvailableProperty) ? "true" : "false");
    b.Append(",\\"settable\\":").Append(Flag(e, AutomationElement.IsValuePatternAvailableProperty) && !Flag(e, ValuePattern.IsReadOnlyProperty) ? "true" : "false");
    b.Append(",\\"toggle\\":").Append(Flag(e, AutomationElement.IsTogglePatternAvailableProperty) ? "true" : "false");
    b.Append(",\\"expand\\":").Append(Flag(e, AutomationElement.IsExpandCollapsePatternAvailableProperty) ? "true" : "false");
    b.Append(",\\"select\\":").Append(Flag(e, AutomationElement.IsSelectionItemPatternAvailableProperty) ? "true" : "false");
    b.Append(",\\"depth\\":").Append(depth).Append('}');
  }

  static IntPtr Handle(long hwnd) {
    IntPtr h = hwnd == 0 ? GetForegroundWindow() : new IntPtr(hwnd);
    if (h == IntPtr.Zero) throw new InvalidOperationException("nothing holds the foreground");
    return h;
  }

  public static string Tree(long hwnd, int max) {
    IntPtr h = Handle(hwnd);
    int left = GetSystemMetrics(76), top = GetSystemMetrics(77);
    AutomationElement root = AutomationElement.FromHandle(h);
    AutomationElement cached = root.GetUpdatedCache(Request(TreeScope.Subtree, AutomationElementMode.None));
    string app = "";
    try { using (Process p = Process.GetProcessById(root.Current.ProcessId)) { app = p.ProcessName ?? ""; } } catch (Exception) { }
    StringBuilder b = new StringBuilder(4096);
    b.Append("{\\"window\\":{\\"id\\":");
    AppendEsc(b, h.ToInt64().ToString());
    b.Append(",\\"title\\":");
    AppendEsc(b, root.Current.Name);
    b.Append(",\\"app\\":");
    AppendEsc(b, app);
    b.Append(",\\"class\\":");
    AppendEsc(b, root.Current.ClassName);
    b.Append("},\\"elements\\":[");
    Stack<KeyValuePair<AutomationElement, int>> stack = new Stack<KeyValuePair<AutomationElement, int>>();
    stack.Push(new KeyValuePair<AutomationElement, int>(cached, 0));
    int count = 0;
    bool truncated = false;
    while (stack.Count > 0) {
      if (count >= max) { truncated = true; break; }
      KeyValuePair<AutomationElement, int> next = stack.Pop();
      if (count > 0) b.Append(',');
      AppendRecord(b, next.Key, next.Value, left, top);
      count++;
      AutomationElementCollection children = next.Key.CachedChildren;
      if (children == null) continue;
      for (int i = children.Count - 1; i >= 0; i--) stack.Push(new KeyValuePair<AutomationElement, int>(children[i], next.Value + 1));
    }
    return b.Append("],\\"truncated\\":").Append(truncated ? "true" : "false").Append('}').ToString();
  }

  static AutomationElement Locate(long hwnd, string rid, CacheRequest request) {
    AutomationElement root = AutomationElement.FromHandle(Handle(hwnd));
    string[] parts = rid.Split('.');
    int[] ids = new int[parts.Length];
    for (int i = 0; i < parts.Length; i++) ids[i] = int.Parse(parts[i]);
    using (request.Activate()) {
      return root.FindFirst(TreeScope.Subtree, new PropertyCondition(AutomationElement.RuntimeIdProperty, ids));
    }
  }

  public static string Find(long hwnd, string rid) {
    AutomationElement e = Locate(hwnd, rid, Request(TreeScope.Element, AutomationElementMode.None));
    if (e == null) return "";
    StringBuilder b = new StringBuilder(256);
    AppendRecord(b, e, 0, GetSystemMetrics(76), GetSystemMetrics(77));
    return b.ToString();
  }

  public static string Act(long hwnd, string rid, string action, string value) {
    AutomationElement e = Locate(hwnd, rid, Request(TreeScope.Element, AutomationElementMode.Full));
    if (e == null) return "gone";
    string failure = null;
    Thread worker = new Thread(delegate () {
      try {
        if (action == "invoke") ((InvokePattern)e.GetCurrentPattern(InvokePattern.Pattern)).Invoke();
        else if (action == "set_value") ((ValuePattern)e.GetCurrentPattern(ValuePattern.Pattern)).SetValue(value);
        else if (action == "toggle") ((TogglePattern)e.GetCurrentPattern(TogglePattern.Pattern)).Toggle();
        else if (action == "expand") ((ExpandCollapsePattern)e.GetCurrentPattern(ExpandCollapsePattern.Pattern)).Expand();
        else if (action == "collapse") ((ExpandCollapsePattern)e.GetCurrentPattern(ExpandCollapsePattern.Pattern)).Collapse();
        else if (action == "select") ((SelectionItemPattern)e.GetCurrentPattern(SelectionItemPattern.Pattern)).Select();
        else if (action == "focus") e.SetFocus();
        else failure = "unknown action " + action;
      } catch (InvalidOperationException ex) {
        failure = "unsupported: " + ex.Message;
      } catch (Exception ex) {
        failure = ex.Message;
      }
    });
    worker.IsBackground = true;
    worker.Start();
    if (!worker.Join(4000)) return "pending";
    return failure == null ? "ok" : "failed: " + failure;
  }
}
`;

// Sent once over stdin on host startup (avoids Windows CreateProcessW's 32,767-char command-line limit).
const HOST_SCRIPT = `param($reader)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -TypeDefinition @'
${CORE_CS}
'@
[IntenticHost]::InitDpi()
$uiaSource = @'
${UIA_CS}
'@
$uiaLoaded = $false
$formsLoaded = $false
function Ensure-Uia {
  if (-not $script:uiaLoaded) {
    Add-Type -ReferencedAssemblies UIAutomationClient, UIAutomationTypes, WindowsBase -TypeDefinition $script:uiaSource
    $script:uiaLoaded = $true
  }
}
function Ensure-Forms {
  if (-not $script:formsLoaded) {
    Add-Type -AssemblyName System.Windows.Forms
    $script:formsLoaded = $true
  }
}
function Say([string]$line) {
  [Console]::Out.WriteLine($line)
  [Console]::Out.Flush()
}
Say '{"ready":true}'
while ($null -ne ($line = $reader.ReadLine())) {
  if ($line.Length -eq 0) { continue }
  $req = $null
  try {
    $req = ConvertFrom-Json -InputObject $line
  } catch {
    Say ('{"id":0,"error":' + [IntenticHost]::Esc($_.Exception.Message) + '}')
    continue
  }
  $id = [int64]$req.id
  try {
    $op = [string]$req.op
    $raw = $null
    switch ($op) {
      'frame' { $raw = [IntenticHost]::FrameJson() }
      'pointer' {
        if ([IntenticHost]::Pointer([int[]]@($req.steps), [bool]$req.addOrigin) -eq 'held') {
          throw 'The person at this computer is holding a mouse button, so the pointer was left alone. Try again in a moment.'
        }
      }
      'touch' { [IntenticHost]::Touch([int[]]@($req.steps), [int]$req.fingers, [int]$req.stepMs, [bool]$req.addOrigin) }
      'key' {
        $mods = if ($null -eq $req.modifiers) { [int[]]@() } else { [int[]]@($req.modifiers) }
        [IntenticHost]::KeyChord($mods, [int]$req.key)
      }
      'type' {
        Ensure-Forms
        $parts = [regex]::Split([string]$req.text, '\\r?\\n')
        for ($i = 0; $i -lt $parts.Length; $i++) {
          if ($parts[$i].Length -gt 0) {
            $escaped = [regex]::Replace($parts[$i], '[+^%~(){}[\\]]', '{$0}')
            [System.Windows.Forms.SendKeys]::SendWait($escaped)
          }
          if ($i -lt $parts.Length - 1) {
            [System.Windows.Forms.SendKeys]::SendWait('{ENTER}')
          }
        }
      }
      'windows' { $raw = [IntenticHost]::ListWindowsJson() }
      'session' { $raw = [IntenticHost]::SessionJson() }
      'focus' { $raw = [IntenticHost]::Esc([IntenticHost]::FocusWindow([int64]$req.hwnd, [int]$req.attempts, [int]$req.polls, [int]$req.pollMs)) }
      'launch' { Start-Process -FilePath ([string]$req.target) | Out-Null }
      'read_clipboard' {
        $clip = Get-Clipboard -Raw
        if ($null -eq $clip) { $clip = '' }
        $raw = [IntenticHost]::Esc([string]$clip)
      }
      'write_clipboard' { Set-Clipboard -Value ([string]$req.text) }
      'uia_tree' { Ensure-Uia; $raw = [IntenticHost]::Esc([IntenticUia]::Tree([int64]$req.hwnd, [int]$req.max)) }
      'uia_find' { Ensure-Uia; $raw = [IntenticHost]::Esc([IntenticUia]::Find([int64]$req.hwnd, [string]$req.rid)) }
      'uia_act' { Ensure-Uia; $raw = [IntenticHost]::Esc([IntenticUia]::Act([int64]$req.hwnd, [string]$req.rid, [string]$req.action, [string]$req.value)) }
      default { throw ("unknown op: " + $op) }
    }
    if ($null -eq $raw) {
      Say ('{"id":' + $id + ',"ok":true}')
    } else {
      Say ('{"id":' + $id + ',"ok":true,"data":' + $raw + '}')
    }
  } catch {
    Say ('{"id":' + $id + ',"error":' + [IntenticHost]::Esc($_.Exception.Message) + '}')
  }
}
`;

// Tiny UTF-16LE base64 bootstrap: reads the base64-encoded HOST_SCRIPT from line 1 of stdin and invokes it.
const BOOTSTRAP = Buffer.from(
    `$ErrorActionPreference='Stop'; $s=New-Object System.IO.StreamReader([Console]::OpenStandardInput(),(New-Object System.Text.UTF8Encoding($false))); $init=[System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($s.ReadLine())); & ([scriptblock]::Create($init)) $s`,
    "utf16le",
).toString("base64");

const HOST_SCRIPT_B64 = Buffer.from(HOST_SCRIPT, "utf8").toString("base64");

type JsonValue = string | number | boolean | null | readonly JsonValue[] | { readonly [key: string]: JsonValue | undefined };
export type HostRequest = { readonly op: string; readonly [key: string]: JsonValue | undefined };

const ReadySchema = z.object({ ready: z.literal(true) });
const ResponseSchema = z.object({
    id: z.number(),
    ok: z.boolean().optional(),
    error: z.string().optional(),
    data: z.unknown().optional(),
});
const TextDataSchema = z.string().catch("");

export const HostFrameSchema = z.object({
    width: z.number().positive(),
    height: z.number().positive(),
    x: z.number().catch(0),
    y: z.number().catch(0),
});

interface Unrefable {
    readonly unref: () => void;
}

type ChildPipe = NodeJS.ReadableStream | NodeJS.WritableStream | null;

const isUnrefable = (stream: ChildPipe): stream is Unrefable & NonNullable<ChildPipe> =>
    stream !== null && "unref" in stream && typeof stream.unref === "function";

interface PendingRequest {
    readonly resolve: (rawData: string | undefined) => void;
    readonly reject: (error: Error) => void;
    readonly timer: ReturnType<typeof setTimeout>;
}

const openHosts = new Set<WindowsHost>();
let exitHooked = false;

export class WindowsHost {
    readonly #command: string;
    readonly #args: readonly string[];
    readonly #sendInit: boolean;
    #child: ChildProcess | undefined;
    #started: Promise<void> | undefined;
    #ready = false;
    #nextId = 0;
    #lineBuf = "";
    readonly #pending = new Map<number, PendingRequest>();

    constructor(command = "powershell.exe", args: readonly string[] = ["-NoProfile", "-NonInteractive", "-EncodedCommand", BOOTSTRAP], sendInit = true) {
        this.#command = command;
        this.#args = args;
        this.#sendInit = sendInit;
    }

    get running(): boolean {
        return this.#ready && this.#child !== undefined && this.#child.exitCode === null;
    }

    close(): void {
        openHosts.delete(this);
        this.#ready = false;
        const child = this.#child;
        this.#child = undefined;
        this.#started = undefined;
        this.#failAll(new DesktopError("Windows desktop host was closed."));
        child?.kill();
    }

    #failAll(error: Error): void {
        for (const pending of this.#pending.values()) {
            clearTimeout(pending.timer);
            pending.reject(error);
        }
        this.#pending.clear();
    }

    #onLine(line: string): void {
        if (line === "") {
            return;
        }
        const parsed = parseJsonWith(line, ResponseSchema);
        if (parsed === undefined) {
            return;
        }
        const pending = this.#pending.get(parsed.id);
        if (pending === undefined) {
            return;
        }
        this.#pending.delete(parsed.id);
        clearTimeout(pending.timer);
        if (parsed.error !== undefined) {
            pending.reject(new DesktopError(`"${this.#command}" failed: ${parsed.error}`));
        } else {
            pending.resolve(parsed.data === undefined ? undefined : JSON.stringify(parsed.data));
        }
    }

    #start(): Promise<void> {
        if (!exitHooked) {
            exitHooked = true;
            process.on("exit", () => {
                for (const host of openHosts) {
                    host.close();
                }
            });
        }
        const child = spawn(this.#command, [...this.#args], { env: environment(), stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
        this.#child = child;
        this.#ready = false;
        this.#lineBuf = "";
        openHosts.add(this);
        // Idle host never keeps Node/Bun alive; active requests hold a ref'd timeout timer.
        child.unref();
        for (const stream of [child.stdin, child.stdout, child.stderr]) {
            if (isUnrefable(stream)) {
                stream.unref();
            }
        }
        let stderrTail = "";
        child.stderr.on("data", (chunk: Buffer) => {
            stderrTail = `${stderrTail}${chunk.toString("utf8")}`.slice(-500);
        });
        child.stdin.on("error", () => undefined);
        return new Promise((resolve, reject) => {
            let settled = false;
            const failStart = (error: Error): void => {
                clearTimeout(timer);
                if (!settled) {
                    settled = true;
                    reject(error);
                }
                if (this.#child === child) {
                    this.#child = undefined;
                    this.#started = undefined;
                    this.#ready = false;
                    openHosts.delete(this);
                    this.#failAll(error);
                }
            };
            const timer = setTimeout(() => {
                failStart(new DesktopError(`"${this.#command}" did not become ready within ${START_TIMEOUT_MS / 1_000}s and was stopped.`));
                child.kill();
            }, START_TIMEOUT_MS);
            child.stdout.on("data", (chunk: Buffer) => {
                this.#lineBuf += chunk.toString("utf8");
                let nl: number;
                while ((nl = this.#lineBuf.indexOf("\n")) >= 0) {
                    const line = this.#lineBuf.slice(0, nl).replace(/\r$/u, "");
                    this.#lineBuf = this.#lineBuf.slice(nl + 1);
                    if (!settled) {
                        if (parseJsonWith(line, ReadySchema) !== undefined) {
                            settled = true;
                            this.#ready = true;
                            clearTimeout(timer);
                            resolve();
                        }
                        continue;
                    }
                    this.#onLine(line);
                }
            });
            child.on("error", (error: NodeJS.ErrnoException) => {
                failStart(
                    error.code === "ENOENT"
                        ? new DesktopError(`This device has no "${this.#command}".`)
                        : new DesktopError(`"${this.#command}" failed: ${errorMessage(error)}`),
                );
            });
            child.on("exit", (code, signal) => {
                const said = stderrTail.trim();
                const ended = code === null ? `ended by ${signal ?? "a signal"}` : `exit ${code}`;
                failStart(new DesktopError(said === "" ? `"${this.#command}" failed (${ended})` : `"${this.#command}" failed: ${said}`));
            });
            if (this.#sendInit) {
                child.stdin.write(`${HOST_SCRIPT_B64}\n`);
            }
        });
    }

    async #request(request: HostRequest, timeoutMs: number): Promise<string | undefined> {
        await (this.#started ??= this.#start());
        const child = this.#child;
        const stdin = child?.stdin;
        if (child === undefined || stdin === null || stdin === undefined) {
            throw new DesktopError(`"${this.#command}" is not running.`);
        }
        this.#nextId += 1;
        const id = this.#nextId;
        return await new Promise<string | undefined>((resolve, reject) => {
            const timer = setTimeout(() => {
                this.#pending.delete(id);
                if (this.#child === child) {
                    this.#child = undefined;
                    this.#started = undefined;
                    this.#ready = false;
                    openHosts.delete(this);
                }
                reject(new DesktopError(`"${this.#command}" did not answer within ${timeoutMs / 1_000}s and was stopped.`));
                child.kill();
            }, timeoutMs);
            this.#pending.set(id, { resolve, reject, timer });
            stdin.write(`${JSON.stringify({ id, ...request })}\n`);
        });
    }

    async call(request: HostRequest, timeoutMs: number = HOST_TIMEOUT_MS): Promise<void> {
        await this.#request(request, timeoutMs);
    }

    // Sends a request and returns the raw JSON serialization of its `data` field ("" when absent).
    async callRaw(request: HostRequest, timeoutMs: number = HOST_TIMEOUT_MS): Promise<string> {
        return (await this.#request(request, timeoutMs)) ?? "";
    }

    // Sends a request whose `data` field is a JSON string and returns the decoded text.
    async callText(request: HostRequest, timeoutMs: number = HOST_TIMEOUT_MS): Promise<string> {
        const raw = await this.#request(request, timeoutMs);
        return raw === undefined ? "" : (parseJsonWith(raw, TextDataSchema) ?? "");
    }

    // Sends a request and validates its `data` payload against `schema` at the I/O boundary.
    async callWith<Schema extends z.ZodType>(request: HostRequest, schema: Schema, timeoutMs: number = HOST_TIMEOUT_MS): Promise<z.output<Schema> | undefined> {
        const raw = await this.#request(request, timeoutMs);
        return raw === undefined ? undefined : parseJsonWith(raw, schema);
    }
}

let sharedHost: WindowsHost | undefined;

export const windowsHost = (): WindowsHost => (sharedHost ??= new WindowsHost());

export const closeWindowsHost = (): void => {
    sharedHost?.close();
    sharedHost = undefined;
};
