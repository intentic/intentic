// A native client that insists on at least 940 pixels even when its tab gets a third of a 1920-pixel screen.
#include <gtk/gtk.h>

static gboolean paint(GtkWidget *widget, cairo_t *cr, gpointer data) {
    cairo_set_source_rgb(cr, 0, 0, 1);
    cairo_paint(cr);
    return TRUE;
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

int main(int argc, char **argv) {
    gtk_init(&argc, &argv);
    // The browser under the native tab should receive clicks on the divider and the neighbouring panes.
    GtkWidget *browser = gtk_window_new(GTK_WINDOW_TOPLEVEL);
    gtk_window_set_title(GTK_WINDOW(browser), "Browser");
    gtk_window_set_decorated(GTK_WINDOW(browser), FALSE);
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
    gtk_main();
}
