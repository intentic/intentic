// A native client that insists on at least 940 pixels even when its tab gets a third of a 1920-pixel screen.
#include <gtk/gtk.h>

static gboolean paint(GtkWidget *widget, cairo_t *cr, gpointer data) {
    cairo_set_source_rgb(cr, 0, 0, 1);
    cairo_paint(cr);
    return TRUE;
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
    gtk_main();
}
