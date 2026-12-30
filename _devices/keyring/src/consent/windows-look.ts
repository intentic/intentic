// THE LOOK OF THE KEYRING'S WINDOWS BOXES, as C# 5 for Windows PowerShell's Add-Type (consent-windows.ts compiles it
// with windows-boxes.ts): the app's palette worked out to sRGB, the rounded sheet the boxes are drawn on, its head with the
// Intentic mark, and the words on it. A namespace block of its own, so the two halves join into one compilation unit
// under the usings consent-windows.ts puts first.
export const LOOK_FORMS = String.raw`
namespace IntenticKeyring {

  // PowerShell is started hidden (windowsHide: STARTF_USESHOWWINDOW with SW_HIDE), and Windows applies that to the
  // first ShowWindow call in the process: ShowDialog's own. The box would exist, run its timer and close unseen, so
  // each one shows itself again from Shown, which a second ShowWindow call does.
  public static class Reveal {
    const int SW_SHOWNORMAL = 1;
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr window, int command);
    public static void Show(Form form) {
      ShowWindow(form.Handle, SW_SHOWNORMAL);
      form.Activate();
    }
  }

  // HOW EVERY BOX LOOKS: the app's own small dialog, not Windows' stock one. The colours are the editor's tokens
  // (_editor/ui semantic-colors.css, _editor/web/src/skins/sunset.css over sanctum.css) worked out to sRGB, in the look the
  // app opens in for the same app mode: Sunset's slate and gold in dark, the warm paper and orange in light. One rounded sheet with
  // the Intentic mark at its head and no title bar, a heading and one quiet line, fields that are soft wells with the
  // accent's rim and halo when focused, a limestone (dark) or orange-tinted (light) plate for the answer beside a quiet
  // Cancel. Drawn at the screen's real DPI; sizes are the app's in logical pixels, scaled by S.
  public static class Look {
    // The content column: the app's small modal (26rem) less its 24px margins.
    public const int WIDTH = 368;
    public const int PAD = 24;
    // How far a focused field's halo reaches out past its rim.
    public const int HALO = 3;
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr window, int attribute, ref int value, int size);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessage(IntPtr window, int message, IntPtr wParam, string lParam);
    const int DWMWA_USE_IMMERSIVE_DARK_MODE = 20;
    const int DWMWA_WINDOW_CORNER_PREFERENCE = 33;
    const int DWMWA_BORDER_COLOR = 34;
    const int DWMWCP_ROUND = 2;
    const int EM_SETCUEBANNER = 0x1501;

    public static bool Dark;
    static float scale = 1f;
    public static string Face = "Segoe UI";
    public static string Strong = "Segoe UI Semibold";
    public static Color Back, Line, Title, Ink, Muted, Subtle, Well, WellLine, WellHover, Focus, Glow, Danger, DangerTint, TickInk;
    public static Color AccentFill, AccentHover, AccentPress, AccentInk, AccentLine, AccentLip;
    public static Color BoringFill, BoringHover, BoringPress, BoringLine, BoringLip;
    public static Color QuietInk, QuietHover, QuietPress;
    // The lotus's own orange, in both looks (the app keeps it off the gold: gold turned it to mud).
    public static readonly Color Mark = Color.FromArgb(224, 123, 39);

    // Before the first window: DPI awareness is the process's, and only counts if set before one exists.
    public static void Begin() {
      try {
        SetProcessDPIAware();
      } catch (Exception) {
        // a Windows too old to say it leaves the box stretched from 96 DPI, still usable
      }
      Application.EnableVisualStyles();
      using (Graphics screen = Graphics.FromHwnd(IntPtr.Zero)) { scale = screen.DpiX / 96f; }
      bool dark = false;
      try {
        object light = Microsoft.Win32.Registry.GetValue(@"HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize", "AppsUseLightTheme", 1);
        dark = light is int && (int)light == 0;
      } catch (Exception) {
        // no app-mode setting to read is Windows' default, the light look
      }
      // The app's face is Public Sans, which Windows does not carry; Windows 11's own Segoe UI Variable is the nearest.
      if (Installed("Segoe UI Variable Text")) Face = "Segoe UI Variable Text";
      if (Installed("Segoe UI Variable Text Semibold")) Strong = "Segoe UI Variable Text Semibold";
      Colors(dark);
    }

    static bool Installed(string family) {
      using (InstalledFontCollection fonts = new InstalledFontCollection()) {
        foreach (FontFamily font in fonts.Families) {
          if (String.Equals(font.Name, family, StringComparison.OrdinalIgnoreCase)) return true;
        }
      }
      return false;
    }

    static Color Hex(int rgb) { return Color.FromArgb((rgb >> 16) & 255, (rgb >> 8) & 255, rgb & 255); }

    // Each value is named after the token it was worked out from.
    public static void Colors(bool dark) {
      Dark = dark;
      if (dark) {
        Back = Hex(0x1e2433);        // --ui-dialog-fill: Sunset's overlay slate
        Line = Hex(0x293040);        // --ui-dialog-line: the sky's light along the edge
        Title = Hex(0xfaf8f6);       // --sanctum-stone-ink
        Ink = Hex(0xefe3cd);         // --role-content
        Muted = Hex(0xb7a68d);       // --role-muted
        Subtle = Hex(0xa8977c);      // --role-subtle
        Well = Hex(0x04060c);        // --sanctum-cut: a field is a well cut into the slate
        WellLine = Hex(0x2a3142);    // --color-line: its faint rim
        WellHover = Hex(0x363d50);   // --color-line-strong
        Focus = Hex(0xc9a05c);       // --sanctum-gold
        Glow = Hex(0x3c3a3a);        // --ui-field-focus-ring: the gold at 18%
        Danger = Hex(0xd3887b);      // --role-danger
        DangerTint = Hex(0x302e3a);  // --role-danger-tint
        AccentFill = Hex(0xbfb39f);  // the committing limestone plate
        AccentHover = Hex(0xcbc0ac);
        AccentPress = Hex(0xb1a590);
        AccentInk = Hex(0x1d160e);
        AccentLine = Hex(0x1e1e22);
        AccentLip = Hex(0xdad2c3);
        BoringFill = Hex(0x343b4a);  // the quiet tiers' slate
        BoringHover = Hex(0x444a59);
        BoringPress = Hex(0x282e3c);
        BoringLine = Hex(0x4a5164);  // --sanctum-rule-strong on it, which an empty tick is drawn in too
        BoringLip = Hex(0x444a56);
        QuietInk = Muted;
        QuietHover = Hex(0x373b45);  // the ink at 12%
        QuietPress = Hex(0x44464f);  // and at 18%
        TickInk = Hex(0x090c15);     // --role-fill-content
      } else {
        Back = Hex(0xfdf9f6);        // --role-card: warm paper
        Line = Hex(0xded9d6);        // --role-line
        Title = Hex(0x29201a);       // --role-content
        Ink = Title;
        Muted = Hex(0x62564e);       // --role-muted
        Subtle = Hex(0x78665c);      // --role-subtle
        Well = Hex(0xf5ede7);        // --role-canvas: a field is the canvas with a rim
        WellLine = Hex(0xc7c1be);    // --ui-field-rest-line
        WellHover = Hex(0xa59f9a);   // --ui-field-hover-line
        Focus = Hex(0xc25600);       // --role-primary-fill
        Glow = Hex(0xf2dcca);        // --ui-field-focus-ring
        Danger = Hex(0xb32e2a);      // --role-danger
        DangerTint = Hex(0xfde3de);  // --role-danger-tint
        AccentFill = Hex(0xfbe3d2);  // --role-primary-tint, with the accent's ink on it
        AccentHover = Hex(0xf6d6bf);
        AccentPress = Hex(0xf2ceb3);
        AccentInk = Hex(0x9e4502);   // --role-accent
        AccentLine = Hex(0xf0c7a8);
        AccentLip = Hex(0xfef8f3);
        BoringFill = Hex(0xece8e4);  // the ink at 8%
        BoringHover = Hex(0xdfdbd7);
        BoringPress = Hex(0xd7d2ce);
        BoringLine = Hex(0xd3cdc9);
        BoringLip = Hex(0xfaf8f6);
        QuietInk = Muted;
        QuietHover = Hex(0xfbeee2);  // --ui-hover-wash
        QuietPress = Hex(0xfae7d6);  // --ui-press-wash
        TickInk = Color.White;
      }
    }

    // Logical pixels to the screen's: fonts are in points and scale by themselves, sizes and spacing do not.
    public static int S(float pixels) { return (int)Math.Round(pixels * scale); }

    // Rounded corners and a hairline from Windows 11's compositor; false where it has none (Windows 10), and the sheet
    // draws its own square edge.
    public static bool Dress(IntPtr window) {
      int on = Dark ? 1 : 0;
      int round = DWMWCP_ROUND;
      int edge = Line.R | (Line.G << 8) | (Line.B << 16);
      try {
        DwmSetWindowAttribute(window, DWMWA_USE_IMMERSIVE_DARK_MODE, ref on, 4);
        if (DwmSetWindowAttribute(window, DWMWA_WINDOW_CORNER_PREFERENCE, ref round, 4) != 0) return false;
        DwmSetWindowAttribute(window, DWMWA_BORDER_COLOR, ref edge, 4);
        return true;
      } catch (Exception) {
        // a Windows without the compositor's attributes keeps square corners, which the sheet draws
        return false;
      }
    }

    public static void Cue(TextBox box, string cue) { SendMessage(box.Handle, EM_SETCUEBANNER, (IntPtr)1, cue); }

    public static GraphicsPath Round(RectangleF r, float radius) {
      GraphicsPath path = new GraphicsPath();
      float d = Math.Min(radius * 2, Math.Min(r.Width, r.Height));
      if (d <= 0) {
        path.AddRectangle(r);
        return path;
      }
      path.AddArc(r.X, r.Y, d, d, 180, 90);
      path.AddArc(r.Right - d, r.Y, d, d, 270, 90);
      path.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
      path.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
      path.CloseFigure();
      return path;
    }

    public static Graphics Smooth(Graphics g) {
      g.SmoothingMode = SmoothingMode.AntiAlias;
      g.PixelOffsetMode = PixelOffsetMode.HighQuality;
      return g;
    }

    // THE MARK: the lotus of the app's favicon.svg (viewBox 7.2 2.6 17.6 20.2), its five petals redrawn as Beziers. Each
    // petal is its right half (top y, five control and end points, bottom y), mirrored about x = 16.
    static readonly float[] SMALL = { 9.5f, 18.1f, 12.5f, 19.2f, 15.2f, 19.2f, 17.6f, 19.2f, 19.8f, 18.1f, 21.7f, 23.2f };
    static readonly float[] MIDDLE = { 6.4f, 18.4f, 9.8f, 19.6f, 12.8f, 19.6f, 15.5f, 19.6f, 18.0f, 18.4f, 20.1f, 21.8f };
    static readonly float[] LARGE = { 3.4f, 18.8f, 7.4f, 20.2f, 10.9f, 20.2f, 14.0f, 20.2f, 16.9f, 18.8f, 19.4f, 21.3f };

    static void Petal(Graphics g, float[] p, float angle, float cx, float cy, int alpha) {
      PointF top = new PointF(16, p[0]);
      PointF bottom = new PointF(16, p[11]);
      PointF[] right = { new PointF(p[1], p[2]), new PointF(p[3], p[4]), new PointF(p[5], p[6]), new PointF(p[7], p[8]), new PointF(p[9], p[10]) };
      PointF[] left = new PointF[5];
      for (int i = 0; i < 5; i++) left[i] = new PointF(32 - right[i].X, right[i].Y);
      using (GraphicsPath path = new GraphicsPath()) {
        path.AddBezier(top, right[0], right[1], right[2]);
        path.AddBezier(right[2], right[3], right[4], bottom);
        path.AddBezier(bottom, left[4], left[3], left[2]);
        path.AddBezier(left[2], left[1], left[0], top);
        path.CloseFigure();
        if (angle != 0) {
          using (Matrix turn = new Matrix()) {
            turn.RotateAt(angle, new PointF(cx, cy));
            path.Transform(turn);
          }
        }
        using (SolidBrush brush = new SolidBrush(Color.FromArgb(alpha, Mark))) g.FillPath(brush, path);
      }
    }

    public static void DrawMark(Graphics g, RectangleF box) {
      float k = Math.Min(box.Width / 17.6f, box.Height / 20.2f);
      GraphicsState was = g.Save();
      Smooth(g);
      g.TranslateTransform(box.X + (box.Width - 17.6f * k) / 2, box.Y + (box.Height - 20.2f * k) / 2);
      g.ScaleTransform(k, k);
      g.TranslateTransform(-7.2f, -2.6f);
      Petal(g, SMALL, -74, 16, 22.6f, 140);
      Petal(g, SMALL, 74, 16, 22.6f, 140);
      Petal(g, MIDDLE, -39, 16, 21.7f, 199);
      Petal(g, MIDDLE, 39, 16, 21.7f, 199);
      Petal(g, LARGE, 0, 0, 0, 255);
      g.Restore(was);
    }

    // The mark as the box's taskbar icon, so a box that opened behind something is found by it.
    public static Icon MarkIcon() {
      using (Bitmap bitmap = new Bitmap(32, 32)) {
        using (Graphics g = Graphics.FromImage(bitmap)) {
          g.Clear(Color.Transparent);
          DrawMark(g, new RectangleF(1, 1, 30, 30));
        }
        return Icon.FromHandle(bitmap.GetHicon());
      }
    }

    static Words Say(Words label, string text, string face, float size, Color color) {
      label.Text = text;
      label.Font = new Font(face, size);
      label.ForeColor = color;
      label.BackColor = Back;
      label.UseMnemonic = false;
      label.AutoSize = true;
      label.MaximumSize = new Size(S(WIDTH), 0);
      label.Size = label.PreferredSize;
      return label;
    }
    public static Words Heading(string text) { return Say(new Words(), text, Strong, 12.5f, Title); }
    public static Words Body(string text) { return Say(new Words(), text, Face, 10f, Muted); }
    public static Words FieldLabel(string text) { return Say(new Words(), text, Strong, 9.5f, Ink); }
    public static Words Note(string text) { return Say(new Words(), text, Face, 9f, Subtle); }

    // What went wrong with the last try: a tinted strip on the sheet, the app's alert, never a bordered box.
    public static Words Problem(string text) {
      Words strip = new Strip();
      strip.Padding = new Padding(S(12), S(9), S(12), S(9));
      strip.MinimumSize = new Size(S(WIDTH), 0);
      return Say(strip, text, Face, 9.5f, Danger);
    }
  }

  // Words that a drag passes through, so the whole sheet moves the box but its fields and buttons.
  public class Words : Label {
    protected override void WndProc(ref Message m) {
      if (m.Msg == 0x84) {
        m.Result = (IntPtr)(-1);
        return;
      }
      base.WndProc(ref m);
    }
  }

  public class Strip : Words {
    protected override void OnPaintBackground(PaintEventArgs e) {
      Graphics g = Look.Smooth(e.Graphics);
      g.Clear(Look.Back);
      using (GraphicsPath path = Look.Round(new RectangleF(0, 0, Width, Height), Look.S(8)))
      using (SolidBrush brush = new SolidBrush(Look.DangerTint)) {
        g.FillPath(brush, path);
      }
    }
  }

  // The box itself: a sheet with no title bar, dragged from anywhere that is not a control, rounded by Windows 11.
  public class Sheet : Form {
    const int WM_NCHITTEST = 0x84;
    const int HTCLIENT = 1;
    const int HTCAPTION = 2;
    const int CS_DROPSHADOW = 0x20000;
    bool rounded;

    public Sheet() {
      SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw | ControlStyles.UserPaint, true);
      Text = "Intentic Passwords";
      Font = new Font(Look.Face, 10f);
      BackColor = Look.Back;
      ForeColor = Look.Ink;
      FormBorderStyle = FormBorderStyle.None;
      AutoScaleMode = AutoScaleMode.None;
      MinimizeBox = false;
      MaximizeBox = false;
      TopMost = true;
      StartPosition = FormStartPosition.CenterScreen;
      Icon = Look.MarkIcon();
    }

    protected override CreateParams CreateParams {
      get {
        CreateParams made = base.CreateParams;
        made.ClassStyle |= CS_DROPSHADOW;
        return made;
      }
    }

    protected override void WndProc(ref Message m) {
      base.WndProc(ref m);
      if (m.Msg == WM_NCHITTEST && m.Result == (IntPtr)HTCLIENT) m.Result = (IntPtr)HTCAPTION;
    }

    protected override void OnHandleCreated(EventArgs e) {
      base.OnHandleCreated(e);
      rounded = Look.Dress(Handle);
    }

    protected override void OnPaint(PaintEventArgs e) {
      base.OnPaint(e);
      if (rounded) return;
      using (Pen pen = new Pen(Look.Line)) e.Graphics.DrawRectangle(pen, 0, 0, Width - 1, Height - 1);
    }
  }

  // The head of every box: the mark and whose box it is, and a quiet × that cancels.
  public class Head : Control {
    public readonly Plate Close;
    public Head() {
      SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw | ControlStyles.UserPaint, true);
      Text = "Intentic Passwords";
      Font = new Font(Look.Face, 9f);
      int side = Look.S(28);
      // Reaches past the column on the right, so the ×'s glyph, not its wash, lines up with the content's edge.
      Size = new Size(Look.S(Look.WIDTH + 8), side);
      Close = new Plate("", Plate.CLOSE);
      Close.Size = new Size(side, side);
      Close.Location = new Point(Width - side, 0);
      Close.TabStop = false;
      Close.DialogResult = DialogResult.Cancel;
      Controls.Add(Close);
    }

    protected override void WndProc(ref Message m) {
      if (m.Msg == 0x84) {
        m.Result = (IntPtr)(-1);
        return;
      }
      base.WndProc(ref m);
    }

    protected override void OnPaint(PaintEventArgs e) {
      Graphics g = e.Graphics;
      g.Clear(Look.Back);
      int mark = Look.S(18);
      Look.DrawMark(g, new RectangleF(0, (Height - mark) / 2f, mark, mark));
      Rectangle words = new Rectangle(mark + Look.S(8), 0, Width - mark - Look.S(8) - Height, Height);
      TextRenderer.DrawText(g, Text, Font, words, Look.Subtle, TextFormatFlags.VerticalCenter | TextFormatFlags.Left | TextFormatFlags.SingleLine | TextFormatFlags.NoPrefix | TextFormatFlags.EndEllipsis);
    }
  }
}
`;
