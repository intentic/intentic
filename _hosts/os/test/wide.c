// A native client that insists on at least 940 pixels even when its tab gets a third of a 1920-pixel screen.
#include <glib-unix.h>
#include <gtk/gtk.h>

static gboolean paint(GtkWidget *widget, cairo_t *cr, gpointer data) {
    cairo_set_source_rgb(cr, 0, 0, 1);
    cairo_paint(cr);
    return TRUE;
}

// A menu of the browser's own page, which is under the window in its tab (tabs.py has the same place).
static gboolean paint_menu(GtkWidget *widget, cairo_t *cr, gpointer data) {
    cairo_set_source_rgb(cr, 128 / 255.0, 0, 0);
    cairo_rectangle(cr, 300, 300, 100, 100);
    cairo_fill(cr);
    return FALSE;
}

// Discord's window: 10 pixels of shadow all round it, which are no part of the window and stay when it stands in a tab.
static const int SHADOW = 10;

static gboolean paint_shadowed(GtkWidget *widget, cairo_t *cr, gpointer data) {
    cairo_set_source_rgb(cr, 1, 0, 0);
    cairo_paint(cr);
    cairo_rectangle(cr, SHADOW, SHADOW, gtk_widget_get_allocated_width(widget) - 2 * SHADOW,
        gtk_widget_get_allocated_height(widget) - 2 * SHADOW);
    cairo_set_source_rgb(cr, 0, 0, 1);
    cairo_fill(cr);
    return TRUE;
}

static void cast_shadow(GtkWidget *widget, gpointer data) {
    gdk_window_set_shadow_width(gtk_widget_get_window(widget), SHADOW, SHADOW, SHADOW, SHADOW);
}

// A dialog with a corner that is no part of it, as the round ones of most are not.
static const int CORNER = 20;

static gboolean paint_dialog(GtkWidget *widget, cairo_t *cr, gpointer data) {
    cairo_set_operator(cr, CAIRO_OPERATOR_SOURCE);
    cairo_set_source_rgb(cr, 0, 1, 0);
    cairo_paint(cr);
    cairo_rectangle(cr, 0, 0, CORNER, CORNER);
    cairo_set_source_rgba(cr, 0, 0, 0, 0);
    cairo_fill(cr);
    return TRUE;
}

// It makes itself larger, which nobody told it.
static gboolean grow(gpointer small) {
    gtk_widget_set_size_request(small, 500, 300);
    return G_SOURCE_REMOVE;
}

int main(int argc, char **argv) {
    gtk_init(&argc, &argv);
    // The browser under the native tab should receive clicks on the divider and the neighbouring panes.
    GtkWidget *browser = gtk_window_new(GTK_WINDOW_TOPLEVEL);
    gtk_window_set_title(GTK_WINDOW(browser), "Browser");
    gtk_window_set_decorated(GTK_WINDOW(browser), FALSE);
    g_signal_connect_after(browser, "draw", G_CALLBACK(paint_menu), NULL);
    gtk_widget_show(browser);

    GtkWidget *window = gtk_window_new(GTK_WINDOW_TOPLEVEL);
    gtk_window_set_title(GTK_WINDOW(window), "Wide");
    gtk_window_set_decorated(GTK_WINDOW(window), FALSE);
    gtk_widget_set_size_request(window, 940, 480);
    g_signal_connect(window, "draw", G_CALLBACK(paint), NULL);
    gtk_widget_show(window);

    // A client that cannot grow to fill the assigned pane.
    GtkWidget *small = gtk_window_new(GTK_WINDOW_TOPLEVEL);
    gtk_window_set_title(GTK_WINDOW(small), "Small");
    gtk_window_set_decorated(GTK_WINDOW(small), FALSE);
    gtk_window_set_resizable(GTK_WINDOW(small), FALSE);
    gtk_widget_set_size_request(small, 400, 200);
    g_signal_connect(small, "draw", G_CALLBACK(paint), NULL);
    gtk_widget_show(small);

    GtkWidget *shadowed = gtk_window_new(GTK_WINDOW_TOPLEVEL);
    gtk_window_set_title(GTK_WINDOW(shadowed), "Shadowed");
    gtk_window_set_decorated(GTK_WINDOW(shadowed), FALSE);
    gtk_window_set_default_size(GTK_WINDOW(shadowed), 400, 200);
    g_signal_connect(shadowed, "realize", G_CALLBACK(cast_shadow), NULL);
    g_signal_connect(shadowed, "draw", G_CALLBACK(paint_shadowed), NULL);
    gtk_widget_show(shadowed);
    // Another part of its shadow is a surface of its own, none of which is over the window.
    GtkWidget *edge = gtk_window_new(GTK_WINDOW_POPUP);
    gtk_window_set_transient_for(GTK_WINDOW(edge), GTK_WINDOW(shadowed));
    gtk_window_set_default_size(GTK_WINDOW(edge), 100, 20);
    gtk_window_move(GTK_WINDOW(edge), 0, -40);
    g_signal_connect(edge, "draw", G_CALLBACK(paint_shadowed), NULL);
    gtk_widget_show(edge);

    GtkWidget *dialog = gtk_window_new(GTK_WINDOW_TOPLEVEL);
    gtk_window_set_title(GTK_WINDOW(dialog), "Dialog");
    gtk_window_set_decorated(GTK_WINDOW(dialog), FALSE);
    gtk_window_set_transient_for(GTK_WINDOW(dialog), GTK_WINDOW(shadowed));
    gtk_window_set_default_size(GTK_WINDOW(dialog), 300, 160);
    gtk_widget_set_app_paintable(dialog, TRUE);
    gtk_widget_set_visual(dialog, gdk_screen_get_rgba_visual(gtk_widget_get_screen(dialog)));
    g_signal_connect(dialog, "draw", G_CALLBACK(paint_dialog), NULL);
    gtk_widget_show(dialog);
    g_unix_signal_add(SIGUSR1, grow, small);
    gtk_main();
}
