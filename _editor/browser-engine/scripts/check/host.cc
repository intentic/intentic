// A WINDOW LIKE INTENTIC BROWSER'S, ON ONE ENGINE, for asking an engine whether it can carry that window: a strip that is
// a page of ours, tabs under it as views that can move to another window while they run, and a menu over a running page.
// Only the check uses it. drive.ts asks the strip to do things, and the strip asks this program.

#include <sys/resource.h>

#include <fstream>
#include <map>
#include <set>
#include <sstream>
#include <string>
#include <vector>

#include "include/base/cef_bind.h"
#include "include/base/cef_callback.h"
#include "include/base/cef_compiler_specific.h"
#include "include/cef_app.h"
#include "include/cef_client.h"
#include "include/cef_command_line.h"
#include "include/cef_request_context.h"
#include "include/views/cef_box_layout.h"
#include "include/views/cef_browser_view.h"
#include "include/views/cef_fill_layout.h"
#include "include/views/cef_overlay_controller.h"
#include "include/views/cef_window.h"
#include "include/wrapper/cef_closure_task.h"
#include "include/wrapper/cef_helpers.h"
#include "include/wrapper/cef_message_router.h"

namespace {

constexpr int kStripHeight = 44;
constexpr int kAddressAccelerator = 7;
// Our own pages, and two sets of signed-in accounts.
const char* const kProfiles[] = {"app", "web", "other"};

std::string g_site;
std::string g_home;
std::vector<std::string> g_events;
std::map<std::string, CefRefPtr<CefRequestContext>> g_profiles;

struct Window {
    int id;
    int front = 0;
    CefRefPtr<CefWindow> window;
    CefRefPtr<CefPanel> body;
    CefRefPtr<CefBrowserView> strip;
    CefRefPtr<CefBrowserView> menu_page;
    CefRefPtr<CefOverlayController> menu;
};
struct Tab {
    int id;
    std::string profile;
    CefRefPtr<CefBrowserView> view;
    Window* window = nullptr;
};
std::map<int, Window*> g_windows;
std::map<int, Tab*> g_tabs;
int g_next_window = 1;
int g_next_tab = 1;

CefMessageRouterConfig RouterConfig() {
    CefMessageRouterConfig config;
    config.js_query_function = "hostQuery";
    config.js_cancel_function = "hostCancel";
    return config;
}

CefRefPtr<CefRequestContext> Profile(const std::string& name) {
    auto found = g_profiles.find(name);
    return found == g_profiles.end() ? CefRequestContext::GetGlobalContext() : found->second;
}

bool Shows(CefRefPtr<CefBrowserView> view, CefRefPtr<CefBrowser> browser) {
    return view && view->GetBrowser() && view->GetBrowser()->IsSame(browser);
}

void Front(Window* window, int tab_id) {
    window->front = tab_id;
    for (auto& [id, tab] : g_tabs) {
        if (tab->window == window) tab->view->SetVisible(id == tab_id);
    }
    window->body->Layout();
}

void Place(Tab* tab, Window* window) {
    tab->window = window;
    window->body->AddChildView(tab->view);
    Front(window, tab->id);
}

// A view is laid out before its page exists, and nothing lays it out again once it does. The menu's page is made see-through
// here too: a page's own background is painted white unless DevTools is asked otherwise.
void Settle(int window_id) {
    auto found = g_windows.find(window_id);
    if (found == g_windows.end() || !found->second->window) return;
    Window* window = found->second;
    if (window->front) Front(window, window->front);
    if (!window->menu) return;
    window->menu_page->SetBackgroundColor(0);
    if (auto browser = window->menu_page->GetBrowser()) {
        auto clear = CefDictionaryValue::Create();
        for (auto channel : {"r", "g", "b", "a"}) clear->SetInt(channel, 0);
        auto params = CefDictionaryValue::Create();
        params->SetDictionary("color", clear);
        browser->GetHost()->ExecuteDevToolsMethod(0, "Emulation.setDefaultBackgroundColorOverride", params);
    }
    CefRect bounds = window->menu->GetBounds();
    CefRect wider = bounds;
    wider.width++;
    window->menu->SetBounds(wider);
    window->menu->SetBounds(bounds);
}

void SettleSoon() {
    for (auto& [id, window] : g_windows) CefPostTask(TID_UI, base::BindOnce(&Settle, id));
}

class PageDelegate : public CefBrowserViewDelegate {
public:
    explicit PageDelegate(int height = 0) : height_(height) {}
    CefSize GetPreferredSize(CefRefPtr<CefView>) override { return CefSize(800, height_); }
    void OnBrowserCreated(CefRefPtr<CefBrowserView>, CefRefPtr<CefBrowser>) override { SettleSoon(); }
    // One Chrome-style page fits in a window and no more, so every page of a window with tabs is Alloy style.
    cef_runtime_style_t GetBrowserRuntimeStyle() override { return CEF_RUNTIME_STYLE_ALLOY; }
    // A window a page opens (a sign-in) becomes a tab beside it, with its link to the page that opened it.
    bool OnPopupBrowserViewCreated(CefRefPtr<CefBrowserView> opener, CefRefPtr<CefBrowserView> popup, bool) override {
        for (auto& [id, tab] : g_tabs) {
            if (!tab->view->IsSame(opener)) continue;
            auto* opened = new Tab{g_next_tab++, tab->profile, popup};
            g_tabs[opened->id] = opened;
            Place(opened, tab->window);
            return true;
        }
        return false;
    }

private:
    int height_;
    IMPLEMENT_REFCOUNTING(PageDelegate);
};

class Queries : public CefMessageRouterBrowserSide::Handler {
public:
    bool OnQuery(CefRefPtr<CefBrowser> browser, CefRefPtr<CefFrame>, int64_t, const CefString& request, bool, CefRefPtr<Callback> callback) override;
};

class Client : public CefClient, public CefLifeSpanHandler, public CefRequestHandler, public CefKeyboardHandler, public CefLoadHandler {
public:
    Client() : router_(CefMessageRouterBrowserSide::Create(RouterConfig())) { router_->AddHandler(&queries_, false); }

    CefRefPtr<CefLifeSpanHandler> GetLifeSpanHandler() override { return this; }
    CefRefPtr<CefRequestHandler> GetRequestHandler() override { return this; }
    CefRefPtr<CefKeyboardHandler> GetKeyboardHandler() override { return this; }
    CefRefPtr<CefLoadHandler> GetLoadHandler() override { return this; }

    void OnLoadEnd(CefRefPtr<CefBrowser>, CefRefPtr<CefFrame> frame, int) override {
        if (frame->IsMain()) SettleSoon();
    }
    bool OnProcessMessageReceived(CefRefPtr<CefBrowser> browser, CefRefPtr<CefFrame> frame, CefProcessId source, CefRefPtr<CefProcessMessage> message) override {
        return router_->OnProcessMessageReceived(browser, frame, source, message);
    }
    void OnBeforeClose(CefRefPtr<CefBrowser> browser) override { router_->OnBeforeClose(browser); }
    void OnRenderProcessTerminated(CefRefPtr<CefBrowser> browser, TerminationStatus, int, const CefString&) override {
        router_->OnRenderProcessTerminated(browser);
        for (auto& [id, tab] : g_tabs) {
            if (Shows(tab->view, browser)) g_events.push_back("crashed " + std::to_string(id));
        }
    }
    bool OnPreKeyEvent(CefRefPtr<CefBrowser>, const CefKeyEvent& event, CefEventHandle, bool*) override {
        if (event.type != KEYEVENT_RAWKEYDOWN || !(event.modifiers & EVENTFLAG_CONTROL_DOWN) || event.windows_key_code != 'T') return false;
        g_events.push_back("before the page: ctrl+t");
        return true;
    }

private:
    Queries queries_;
    CefRefPtr<CefMessageRouterBrowserSide> router_;
    IMPLEMENT_REFCOUNTING(Client);
};
CefRefPtr<Client> g_client;

// A page of ours, marked for the renderer as one that gets the way to ask.
CefRefPtr<CefBrowserView> OurPage(const std::string& path, int height) {
    auto info = CefDictionaryValue::Create();
    info->SetBool("ours", true);
    return CefBrowserView::CreateBrowserView(g_client, g_site + path, CefBrowserSettings(), info, Profile("app"), new PageDelegate(height));
}

class WindowDelegate : public CefWindowDelegate {
public:
    explicit WindowDelegate(Window* window) : window_(window) {}

    void OnWindowCreated(CefRefPtr<CefWindow> created) override {
        window_->window = created;
        CefBoxLayoutSettings column;
        column.horizontal = false;
        column.cross_axis_alignment = CEF_AXIS_ALIGNMENT_STRETCH;
        auto layout = created->SetToBoxLayout(column);
        window_->strip = OurPage("/strip.html?window=" + std::to_string(window_->id), kStripHeight);
        created->AddChildView(window_->strip);
        window_->body = CefPanel::CreatePanel(nullptr);
        window_->body->SetToFillLayout();
        created->AddChildView(window_->body);
        layout->SetFlexForView(window_->strip, 0);
        layout->SetFlexForView(window_->body, 1);
        created->Layout();
        created->SetTitle("Engine check");
        created->SetAccelerator(kAddressAccelerator, 'L', false, true, false, true);
        created->Show();
    }
    bool OnAccelerator(CefRefPtr<CefWindow>, int id) override {
        g_events.push_back("accelerator " + std::to_string(id));
        return true;
    }
    void OnWindowDestroyed(CefRefPtr<CefWindow>) override {
        window_->menu = nullptr;
        window_->menu_page = nullptr;
        window_->strip = nullptr;
        window_->body = nullptr;
        window_->window = nullptr;
        g_windows.erase(window_->id);
        if (g_windows.empty()) CefQuitMessageLoop();
    }
    bool IsFrameless(CefRefPtr<CefWindow>) override { return true; }
    CefRect GetInitialBounds(CefRefPtr<CefWindow>) override { return CefRect(0, 0, 900, 600); }
    cef_runtime_style_t GetWindowRuntimeStyle() override { return CEF_RUNTIME_STYLE_ALLOY; }

private:
    Window* window_;
    IMPLEMENT_REFCOUNTING(WindowDelegate);
};

Window* OpenWindow() {
    auto* window = new Window{g_next_window++};
    g_windows[window->id] = window;
    CefWindow::CreateTopLevelWindow(new WindowDelegate(window));
    return window;
}

int OpenTab(Window* window, const std::string& url, const std::string& profile) {
    auto* tab = new Tab{g_next_tab++, profile};
    tab->view = CefBrowserView::CreateBrowserView(g_client, url, CefBrowserSettings(), nullptr, Profile(profile), new PageDelegate());
    g_tabs[tab->id] = tab;
    Place(tab, window);
    return tab->id;
}

// The tab leaves for a window of its own, and the one behind it comes forward.
int Detach(Window* from, Tab* tab) {
    from->body->RemoveChildView(tab->view);
    Window* to = OpenWindow();
    Place(tab, to);
    for (auto& [id, other] : g_tabs) {
        if (other->window != from) continue;
        Front(from, id);
        break;
    }
    return to->id;
}

void ShowMenu(Window* window, const CefRect& bounds) {
    if (!window->menu) {
        window->menu_page = OurPage("/menu.html", bounds.height);
        window->menu = window->window->AddOverlayView(window->menu_page, CEF_DOCKING_MODE_CUSTOM, true);
    }
    window->menu->SetBounds(bounds);
    window->menu->SetVisible(true);
}

// Who asks is told by the view the question came from, never by anything the page says about itself.
bool Queries::OnQuery(CefRefPtr<CefBrowser> browser, CefRefPtr<CefFrame>, int64_t, const CefString& request, bool, CefRefPtr<Callback> callback) {
    Window* window = nullptr;
    for (auto& [id, candidate] : g_windows) {
        if (Shows(candidate->strip, browser) || Shows(candidate->menu_page, browser)) window = candidate;
    }
    if (!window) {
        callback->Failure(403, "not a page of ours");
        return true;
    }
    std::istringstream words(request.ToString());
    std::ostringstream answer;
    std::string verb;
    words >> verb;
    if (verb == "open") {
        std::string url;
        std::string profile;
        words >> url >> profile;
        answer << OpenTab(window, url, profile);
    } else if (verb == "front") {
        int tab;
        words >> tab;
        Front(window, tab);
    } else if (verb == "detach") {
        int tab;
        words >> tab;
        answer << Detach(window, g_tabs.at(tab));
    } else if (verb == "attach") {
        int id;
        int to;
        words >> id >> to;
        Tab* tab = g_tabs.at(id);
        tab->window->body->RemoveChildView(tab->view);
        Place(tab, g_windows.at(to));
    } else if (verb == "menu") {
        CefRect bounds;
        words >> bounds.x >> bounds.y >> bounds.width >> bounds.height;
        ShowMenu(window, bounds);
    } else if (verb == "hide-menu") {
        window->menu->SetVisible(false);
    } else if (verb == "focus") {
        int tab;
        words >> tab;
        g_tabs.at(tab)->view->RequestFocus();
    } else if (verb == "key") {
        int code;
        int modifiers;
        words >> code >> modifiers;
        window->window->SendKeyPress(code, modifiers);
    } else if (verb == "events") {
        for (auto& event : g_events) answer << event << "\n";
    } else {
        callback->Failure(404, "unknown: " + verb);
        return true;
    }
    callback->Success(answer.str());
    return true;
}

// A page made in a profile that is still loading comes up blank, so the window waits for all of them.
class ProfileReady : public CefRequestContextHandler {
public:
    explicit ProfileReady(std::string name) : name_(std::move(name)) {}
    void OnRequestContextInitialized(CefRefPtr<CefRequestContext>) override {
        static std::set<std::string> ready;
        ready.insert(name_);
        if (ready.size() == std::size(kProfiles)) OpenWindow();
    }

private:
    std::string name_;
    IMPLEMENT_REFCOUNTING(ProfileReady);
};

class App : public CefApp, public CefBrowserProcessHandler, public CefRenderProcessHandler {
public:
    CefRefPtr<CefBrowserProcessHandler> GetBrowserProcessHandler() override { return this; }
    CefRefPtr<CefRenderProcessHandler> GetRenderProcessHandler() override { return this; }

    void OnContextInitialized() override {
        g_client = new Client;
        for (const char* name : kProfiles) {
            CefRequestContextSettings settings;
            CefString(&settings.cache_path) = g_home + "/profile/" + name;
            g_profiles[name] = CefRequestContext::CreateContext(settings, new ProfileReady(name));
        }
    }

    void OnWebKitInitialized() override { router_ = CefMessageRouterRendererSide::Create(RouterConfig()); }
    void OnBrowserCreated(CefRefPtr<CefBrowser> browser, CefRefPtr<CefDictionaryValue> info) override {
        if (info && info->HasKey("ours")) ours_.insert(browser->GetIdentifier());
    }
    void OnContextCreated(CefRefPtr<CefBrowser> browser, CefRefPtr<CefFrame> frame, CefRefPtr<CefV8Context> context) override {
        if (ours_.count(browser->GetIdentifier())) router_->OnContextCreated(browser, frame, context);
    }
    void OnContextReleased(CefRefPtr<CefBrowser> browser, CefRefPtr<CefFrame> frame, CefRefPtr<CefV8Context> context) override {
        if (ours_.count(browser->GetIdentifier())) router_->OnContextReleased(browser, frame, context);
    }
    bool OnProcessMessageReceived(CefRefPtr<CefBrowser> browser, CefRefPtr<CefFrame> frame, CefProcessId source, CefRefPtr<CefProcessMessage> message) override {
        return router_->OnProcessMessageReceived(browser, frame, source, message);
    }

private:
    CefRefPtr<CefMessageRouterRendererSide> router_;
    std::set<int> ours_;
    IMPLEMENT_REFCOUNTING(App);
};

}  // namespace

// Every process of the engine's runs this too. One that is forked is given another stack canary than main was entered
// with, so with the protection on, as Ubuntu's compiler has it, each would end as a crash.
NO_STACK_PROTECTOR int main(int argc, char** argv) {
    // As the browser's program does (leave_no_dumps in window/src/main.rs), and for its reason.
    rlimit dumps;
    if (getrlimit(RLIMIT_CORE, &dumps) == 0) {
        dumps.rlim_cur = 1;
        setrlimit(RLIMIT_CORE, &dumps);
    }

    CefMainArgs args(argc, argv);
    CefRefPtr<App> app = new App;
    int code = CefExecuteProcess(args, app, nullptr);
    if (code >= 0) return code;

    auto flags = CefCommandLine::CreateCommandLine();
    flags->InitFromArgv(argc, argv);
    g_site = flags->GetSwitchValue("site").ToString();
    g_home = flags->GetSwitchValue("home").ToString();
    CefSettings settings;
    CefString(&settings.root_cache_path) = g_home + "/profile";
    CefString(&settings.cache_path) = g_home + "/profile/Default";
    settings.log_severity = LOGSEVERITY_WARNING;
    settings.remote_debugging_port = std::stoi(flags->GetSwitchValue("port").ToString());
    settings.background_color = 0xFFFFFFFF;
    if (!CefInitialize(args, settings, app, nullptr)) return 1;
    CefRunMessageLoop();
    CefShutdown();
    return 0;
}
