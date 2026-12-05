// THE KEYRING'S WINDOWS BOXES, as C# 5 for Windows PowerShell's Add-Type (consent-windows.ts compiles it with
// windows-look.ts, whose Look, Sheet and Head these draw with): the app's buttons, fields and tick drawn by hand, the
// column they are laid out in, and the three boxes, the recovery key or passphrase, the type-once value, and a choice.
export const BOX_FORMS = String.raw`
namespace IntenticKeyring {
  // A button in one of the app's tiers (_editor/ui button.ts): ACCENT completes what the box is open for, BORING is the
  // neutral plate an agent's choices wear, QUIET leaves (Cancel), CLOSE is the head's ×. Plates are lit from above: a
  // face that brightens toward the top, a lit lip, and a press that sinks them.
  public class Plate : Button {
    public const int ACCENT = 0;
    public const int BORING = 1;
    public const int QUIET = 2;
    public const int CLOSE = 3;
    readonly int tier;
    bool over;
    bool down;

    public Plate(string text, int tier) {
      this.tier = tier;
      SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
      Text = text;
      FlatStyle = FlatStyle.Flat;
      FlatAppearance.BorderSize = 0;
      UseVisualStyleBackColor = false;
      UseMnemonic = false;
      BackColor = Look.Back;
      Cursor = Cursors.Hand;
      Font = new Font(tier == ACCENT ? Look.Strong : Look.Face, 10f);
      Size words = TextRenderer.MeasureText(text, Font, Size.Empty, TextFormatFlags.SingleLine | TextFormatFlags.NoPrefix);
      Size = new Size(Math.Max(Look.S(tier == QUIET ? 80 : 96), words.Width + Look.S(32)), Look.S(36));
    }

    protected override void OnMouseEnter(EventArgs e) { over = true; Invalidate(); base.OnMouseEnter(e); }
    protected override void OnMouseLeave(EventArgs e) { over = false; down = false; Invalidate(); base.OnMouseLeave(e); }
    protected override void OnMouseDown(MouseEventArgs e) { if (e.Button == MouseButtons.Left) { down = true; Invalidate(); } base.OnMouseDown(e); }
    protected override void OnMouseUp(MouseEventArgs e) { down = false; Invalidate(); base.OnMouseUp(e); }
    protected override void OnGotFocus(EventArgs e) { Invalidate(); base.OnGotFocus(e); }
    protected override void OnLostFocus(EventArgs e) { Invalidate(); base.OnLostFocus(e); }

    static Color Toward(Color from, Color to, float share) {
      return Color.FromArgb((int)(from.R + (to.R - from.R) * share), (int)(from.G + (to.G - from.G) * share), (int)(from.B + (to.B - from.B) * share));
    }

    protected override void OnPaint(PaintEventArgs e) {
      Graphics g = Look.Smooth(e.Graphics);
      g.Clear(Look.Back);
      RectangleF r = new RectangleF(0.5f, 0.5f, Width - 1f, Height - 1f);
      float radius = Look.S(tier == CLOSE ? 6 : 8);
      Color fill = Color.Empty;
      Color line = Color.Empty;
      Color lip = Color.Empty;
      Color ink;
      if (tier == ACCENT) {
        fill = down ? Look.AccentPress : over ? Look.AccentHover : Look.AccentFill;
        line = Look.AccentLine;
        lip = Look.AccentLip;
        ink = Look.AccentInk;
      } else if (tier == BORING) {
        fill = down ? Look.BoringPress : over ? Look.BoringHover : Look.BoringFill;
        line = Look.BoringLine;
        lip = Look.BoringLip;
        ink = Look.Ink;
      } else {
        if (down) fill = Look.QuietPress;
        else if (over) fill = Look.QuietHover;
        ink = over ? Look.Ink : tier == CLOSE ? Look.Subtle : Look.QuietInk;
      }
      using (GraphicsPath path = Look.Round(r, radius)) {
        if (!fill.IsEmpty && !lip.IsEmpty && !down) {
          using (LinearGradientBrush face = new LinearGradientBrush(new RectangleF(0, 0, Width, Height), fill, fill, LinearGradientMode.Vertical)) {
            ColorBlend blend = new ColorBlend(3);
            blend.Colors = new Color[] { Toward(fill, Color.White, Look.Dark ? 0.16f : 0.3f), fill, Toward(fill, Color.Black, 0.04f) };
            blend.Positions = new float[] { 0f, 0.55f, 1f };
            face.InterpolationColors = blend;
            g.FillPath(face, path);
          }
          g.SetClip(path);
          using (Pen pen = new Pen(lip)) g.DrawLine(pen, r.X + radius / 2, 1.5f, r.Right - radius / 2, 1.5f);
          g.ResetClip();
        } else if (!fill.IsEmpty) {
          using (SolidBrush brush = new SolidBrush(fill)) g.FillPath(brush, path);
        }
        if (!line.IsEmpty) {
          using (Pen pen = new Pen(line)) g.DrawPath(pen, path);
        }
      }
      if (Focused && ShowFocusCues) {
        float w = Look.S(2);
        using (GraphicsPath ring = Look.Round(new RectangleF(w / 2, w / 2, Width - w, Height - w), radius))
        using (Pen pen = new Pen(Look.Focus, w)) {
          g.DrawPath(pen, ring);
        }
      }
      if (tier == CLOSE) {
        float c = Width / 2f;
        float arm = Look.S(4.5f);
        using (Pen pen = new Pen(ink, Math.Max(1f, Look.S(1.5f)))) {
          pen.StartCap = LineCap.Round;
          pen.EndCap = LineCap.Round;
          g.DrawLine(pen, c - arm, c - arm, c + arm, c + arm);
          g.DrawLine(pen, c + arm, c - arm, c - arm, c + arm);
        }
        return;
      }
      TextRenderer.DrawText(g, Text, Font, ClientRectangle, ink, TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.SingleLine | TextFormatFlags.NoPrefix);
    }
  }

  // A text field: a soft well the column's width, its rim the accent with a halo of it while it has the caret. The
  // control reaches HALO past the rim on every side, for the halo; the text box inside is borderless.
  public class Well : Control {
    public readonly TextBox Box;
    bool over;

    public Well(bool secret, bool mono, string cue) {
      SetStyle(ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw | ControlStyles.UserPaint, true);
      TabStop = false;
      Cursor = Cursors.IBeam;
      int halo = Look.S(Look.HALO);
      Size = new Size(Look.S(Look.WIDTH) + 2 * halo, Look.S(40) + 2 * halo);
      Box = new TextBox();
      Box.BorderStyle = BorderStyle.None;
      Box.UseSystemPasswordChar = secret;
      Box.Font = mono ? new Font("Consolas", 11.5f) : new Font(Look.Face, 11f);
      Box.BackColor = Look.Well;
      Box.ForeColor = Look.Ink;
      int inset = halo + Look.S(12);
      Box.Width = Width - 2 * inset;
      Box.Location = new Point(inset, (Height - Box.Height) / 2);
      Controls.Add(Box);
      Box.GotFocus += delegate(object sender, EventArgs e) { Invalidate(); };
      Box.LostFocus += delegate(object sender, EventArgs e) { Invalidate(); };
      Box.MouseEnter += delegate(object sender, EventArgs e) { over = true; Invalidate(); };
      Box.MouseLeave += delegate(object sender, EventArgs e) { over = false; Invalidate(); };
      if (cue != null) {
        Box.HandleCreated += delegate(object sender, EventArgs e) { Look.Cue(Box, cue); };
      }
    }

    protected override void OnMouseEnter(EventArgs e) { over = true; Invalidate(); base.OnMouseEnter(e); }
    protected override void OnMouseLeave(EventArgs e) { over = false; Invalidate(); base.OnMouseLeave(e); }
    protected override void OnMouseDown(MouseEventArgs e) { Box.Focus(); base.OnMouseDown(e); }

    protected override void OnPaint(PaintEventArgs e) {
      Graphics g = Look.Smooth(e.Graphics);
      g.Clear(Look.Back);
      float halo = Look.S(Look.HALO);
      float radius = Look.S(8);
      bool focused = Box.Focused;
      if (focused) {
        using (GraphicsPath glow = Look.Round(new RectangleF(0, 0, Width, Height), radius + halo))
        using (SolidBrush brush = new SolidBrush(Look.Glow)) {
          g.FillPath(brush, glow);
        }
      }
      RectangleF rim = new RectangleF(halo + 0.5f, halo + 0.5f, Width - 2 * halo - 1, Height - 2 * halo - 1);
      using (GraphicsPath path = Look.Round(rim, radius))
      using (SolidBrush brush = new SolidBrush(Look.Well))
      using (Pen pen = new Pen(focused ? Look.Focus : over ? Look.WellHover : Look.WellLine)) {
        g.FillPath(brush, path);
        g.DrawPath(pen, path);
      }
    }
  }

  // A tick: a small rounded box, filled with the accent and checked while on.
  public class Tick : CheckBox {
    bool over;

    public Tick(string text, bool on) {
      SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
      Text = text;
      Checked = on;
      AutoSize = false;
      UseMnemonic = false;
      Cursor = Cursors.Hand;
      Font = new Font(Look.Face, 10f);
      BackColor = Look.Back;
      Size words = TextRenderer.MeasureText(text, Font, Size.Empty, TextFormatFlags.SingleLine | TextFormatFlags.NoPrefix);
      Size = new Size(Look.S(28) + words.Width, Math.Max(Look.S(24), words.Height));
    }

    protected override void OnMouseEnter(EventArgs e) { over = true; Invalidate(); base.OnMouseEnter(e); }
    protected override void OnMouseLeave(EventArgs e) { over = false; Invalidate(); base.OnMouseLeave(e); }
    protected override void OnCheckedChanged(EventArgs e) { Invalidate(); base.OnCheckedChanged(e); }
    protected override void OnGotFocus(EventArgs e) { Invalidate(); base.OnGotFocus(e); }
    protected override void OnLostFocus(EventArgs e) { Invalidate(); base.OnLostFocus(e); }

    protected override void OnPaint(PaintEventArgs e) {
      Graphics g = Look.Smooth(e.Graphics);
      g.Clear(Look.Back);
      float side = Look.S(18);
      float top = (Height - side) / 2f;
      RectangleF box = new RectangleF(0.5f + Look.S(1), top + 0.5f, side - 1, side - 1);
      using (GraphicsPath path = Look.Round(box, Look.S(5))) {
        if (Checked) {
          using (SolidBrush brush = new SolidBrush(Look.Focus)) g.FillPath(brush, path);
          using (Pen pen = new Pen(Look.TickInk, Math.Max(1.5f, Look.S(2)))) {
            pen.StartCap = LineCap.Round;
            pen.EndCap = LineCap.Round;
            pen.LineJoin = LineJoin.Round;
            g.DrawLines(pen, new PointF[] {
              new PointF(box.X + side * 0.26f, box.Y + side * 0.52f),
              new PointF(box.X + side * 0.43f, box.Y + side * 0.68f),
              new PointF(box.X + side * 0.74f, box.Y + side * 0.34f),
            });
          }
        } else {
          using (SolidBrush brush = new SolidBrush(Look.Well)) g.FillPath(brush, path);
          using (Pen pen = new Pen(over ? Look.WellHover : Look.Dark ? Look.BoringLine : Look.WellLine)) g.DrawPath(pen, path);
        }
      }
      if (Focused && ShowFocusCues) {
        RectangleF ring = RectangleF.Inflate(box, Look.S(2), Look.S(2));
        using (GraphicsPath path = Look.Round(ring, Look.S(7)))
        using (Pen pen = new Pen(Look.Focus, Look.S(1.5f))) {
          g.DrawPath(pen, path);
        }
      }
      Rectangle words = new Rectangle(Look.S(28), 0, Width - Look.S(28), Height);
      TextRenderer.DrawText(g, Text, Font, words, Look.Ink, TextFormatFlags.VerticalCenter | TextFormatFlags.Left | TextFormatFlags.SingleLine | TextFormatFlags.NoPrefix);
    }
  }

  // Lays a box out top to bottom in the column, by hand: a field's halo reaches out past the column, which a flow
  // layout cannot place.
  public class Stack {
    readonly Form form;
    readonly int x;
    int y;
    int tab;

    public Stack(Form form) {
      this.form = form;
      x = Look.S(Look.PAD);
      y = Look.S(16);
    }

    public void Gap(int pixels) { y += Look.S(pixels); }

    public void Put(Control control) {
      control.Location = new Point(x, y);
      Add(control);
      y += control.Height;
    }

    public void Put(Well well) {
      int halo = Look.S(Look.HALO);
      well.Location = new Point(x - halo, y - halo);
      Add(well);
      y += well.Height - 2 * halo;
    }

    // Buttons in one row on the column's right, in reading order, the answer last.
    public void Answers(params Plate[] plates) {
      int gap = Look.S(8);
      int width = 0;
      int height = 0;
      foreach (Plate plate in plates) {
        width += plate.Width + (width == 0 ? 0 : gap);
        height = Math.Max(height, plate.Height);
      }
      int at = x + Look.S(Look.WIDTH) - width;
      foreach (Plate plate in plates) {
        plate.Location = new Point(at, y);
        Add(plate);
        at += plate.Width + gap;
      }
      y += height;
    }

    // Buttons from the column's left, wrapping, in the order given.
    public void Choices(Plate[] plates) {
      int gap = Look.S(8);
      int at = x;
      foreach (Plate plate in plates) {
        if (at > x && at + plate.Width > x + Look.S(Look.WIDTH)) {
          at = x;
          y += plate.Height + gap;
        }
        plate.Location = new Point(at, y);
        Add(plate);
        at += plate.Width + gap;
      }
      if (plates.Length > 0) y += plates[plates.Length - 1].Height;
    }

    void Add(Control control) {
      control.TabIndex = tab++;
      form.Controls.Add(control);
    }

    public void Finish() {
      form.ClientSize = new Size(2 * x + Look.S(Look.WIDTH), y + Look.S(Look.PAD));
    }

    // The head, the heading and the message every box opens with.
    public Head Open(string title, string message) {
      Head head = new Head();
      Put(head);
      Gap(14);
      Put(Look.Heading(title));
      if (!String.IsNullOrEmpty(message)) {
        Gap(6);
        Put(Look.Body(message));
      }
      return head;
    }
  }

  // Each box is built by Build and shown by Ask, so a test can draw one without putting it on anybody's screen. The
  // answer's controls are found by name: "answer", and for the type-once box "user" and "keep".
  public static class Passphrase {
    // The recovery key box: what is asked as its heading, why under it, what went wrong with the last try (when it did)
    // in a red strip, and one field, labelled and noted by what it asks for (consent.ts PASSPHRASE_FIELD), shaped like
    // the recovery key when that is what it asks.
    public static Form Build(string title, string message, string problem, string label, string note, bool key) {
      Sheet form = new Sheet();
      Stack stack = new Stack(form);
      stack.Open(title, message);
      if (!String.IsNullOrEmpty(problem)) {
        stack.Gap(16);
        stack.Put(Look.Problem(problem));
      }
      stack.Gap(20);
      stack.Put(Look.FieldLabel(label));
      stack.Gap(8);
      Well well = new Well(true, key, key ? "XXXXX-XXXXX-XXXXX-XXXXX-XXXXX-XXXXX" : null);
      well.Box.Name = "answer";
      stack.Put(well);
      if (!String.IsNullOrEmpty(note)) {
        stack.Gap(8);
        stack.Put(Look.Note(note));
      }
      stack.Gap(24);
      Plate cancel = new Plate("Cancel", Plate.QUIET);
      cancel.DialogResult = DialogResult.Cancel;
      Plate ok = new Plate("Continue", Plate.ACCENT);
      ok.DialogResult = DialogResult.OK;
      stack.Answers(cancel, ok);
      stack.Finish();
      form.AcceptButton = ok;
      form.CancelButton = cancel;
      return form;
    }

    public static string Ask(string title, string message, string problem, string label, string note, bool key, int seconds) {
      Look.Begin();
      Form form = Build(title, message, problem, label, note, key);
      TextBox box = (TextBox)form.Controls.Find("answer", true)[0];
      System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer();
      timer.Interval = seconds * 1000;
      timer.Tick += delegate(object sender, EventArgs e) { form.DialogResult = DialogResult.Cancel; form.Close(); };
      form.Shown += delegate(object sender, EventArgs e) { Reveal.Show(form); box.Focus(); timer.Start(); };
      DialogResult result = form.ShowDialog();
      timer.Stop();
      return result == DialogResult.OK ? box.Text : null;
    }
  }

  // The type-once box: a value (hidden) and, when asked for, a user name, with a "Remember it" tick. Answers null on
  // Cancel, else the three joined by NUL (user, remember, value), which none of them holds.
  public static class ValueBox {
    public static Form Build(string title, string message, bool remember, bool askUser, string user) {
      Sheet form = new Sheet();
      Stack stack = new Stack(form);
      stack.Open(title, message);
      Well userWell = new Well(false, false, null);
      userWell.Box.Name = "user";
      userWell.Box.Text = user == null ? "" : user;
      if (askUser) {
        stack.Gap(20);
        stack.Put(Look.FieldLabel("User name"));
        stack.Gap(8);
        stack.Put(userWell);
      }
      stack.Gap(askUser ? 16 : 20);
      stack.Put(Look.FieldLabel("Password"));
      stack.Gap(8);
      Well well = new Well(true, false, null);
      well.Box.Name = "answer";
      stack.Put(well);
      stack.Gap(12);
      Tick keep = new Tick("Remember it in Passwords", remember);
      keep.Name = "keep";
      stack.Put(keep);
      stack.Gap(24);
      Plate cancel = new Plate("Cancel", Plate.QUIET);
      cancel.DialogResult = DialogResult.Cancel;
      Plate ok = new Plate("Continue", Plate.ACCENT);
      ok.DialogResult = DialogResult.OK;
      stack.Answers(cancel, ok);
      stack.Finish();
      form.AcceptButton = ok;
      form.CancelButton = cancel;
      // Kept on the form even when not shown, so Ask reads one control either way.
      form.Tag = userWell.Box;
      return form;
    }

    public static string Ask(string title, string message, bool remember, bool askUser, string user, int seconds) {
      Look.Begin();
      Form form = Build(title, message, remember, askUser, user);
      TextBox userBox = (TextBox)form.Tag;
      TextBox box = (TextBox)form.Controls.Find("answer", true)[0];
      CheckBox keep = (CheckBox)form.Controls.Find("keep", true)[0];
      System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer();
      timer.Interval = seconds * 1000;
      timer.Tick += delegate(object sender, EventArgs e) { form.DialogResult = DialogResult.Cancel; form.Close(); };
      form.Shown += delegate(object sender, EventArgs e) { Reveal.Show(form); if (askUser && userBox.Text == "") userBox.Focus(); else box.Focus(); timer.Start(); };
      DialogResult result = form.ShowDialog();
      timer.Stop();
      if (result != DialogResult.OK || box.Text == "") return null;
      return userBox.Text + "\0" + (keep.Checked ? "1" : "0") + "\0" + box.Text;
    }
  }

  // A few buttons, one per answer, in the order given, none of them louder than another. Answers the chosen one's
  // index, or -1 on the head's ×, Escape or time out; the form's Tag holds it while it is open.
  public static class Choice {
    public static Form Build(string title, string message, string[] labels) {
      Sheet form = new Sheet();
      form.Tag = -1;
      Stack stack = new Stack(form);
      Head head = stack.Open(title, message);
      stack.Gap(20);
      Plate[] plates = new Plate[labels.Length];
      for (int i = 0; i < labels.Length; i++) {
        Plate plate = new Plate(labels[i], Plate.BORING);
        // Narrower than an answer button, so the usual four (Allow once … Deny) sit in one row.
        plate.Width = Math.Max(Look.S(60), TextRenderer.MeasureText(labels[i], plate.Font, Size.Empty, TextFormatFlags.SingleLine | TextFormatFlags.NoPrefix).Width + Look.S(18));
        int index = i;
        plate.Click += delegate(object sender, EventArgs e) { form.Tag = index; form.Close(); };
        plates[i] = plate;
      }
      stack.Choices(plates);
      stack.Finish();
      form.CancelButton = head.Close;
      return form;
    }

    public static int Ask(string title, string message, string[] labels, int seconds) {
      Look.Begin();
      Form form = Build(title, message, labels);
      System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer();
      timer.Interval = seconds * 1000;
      timer.Tick += delegate(object sender, EventArgs e) { form.Tag = -1; form.Close(); };
      form.Shown += delegate(object sender, EventArgs e) { Reveal.Show(form); timer.Start(); };
      form.ShowDialog();
      timer.Stop();
      return (int)form.Tag;
    }
  }
}
`;
