"""Backend tests for the Markdown notebook server (stdlib unittest).

Uses Flask's test client against the real app. The notebook/config folders are
redirected to a temp dir via NOTEBOOK_DATA_DIR / NOTEBOOK_CONFIG_DIR so the
project's real notebook/ and config/ are never touched.

Run:  .venv_$(hostname)/bin/python -m unittest discover -s tests -v
  or:  .venv_$(hostname)/bin/python -m pytest tests   (if pytest is installed)
"""

import base64
import contextlib
import io
import json
import os
import queue
import re
import runpy
import shutil
import socket
import sys
import tempfile
import threading
import time
import unittest
import xml.etree.ElementTree as ET
from unittest import mock
from http.server import BaseHTTPRequestHandler

# Put the project root on sys.path so `import app` works from tests/.
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

# Redirect notebook/config to a temp dir BEFORE importing the app module (the
# module resolves DATA_DIR/CONFIG_DIR at import time and calls seed()).
_TMP = tempfile.mkdtemp(prefix="nbtest_")
os.environ["NOTEBOOK_DATA_DIR"] = os.path.join(_TMP, "notebook")
os.environ["NOTEBOOK_CONFIG_DIR"] = os.path.join(_TMP, "config")

import app as nb  # noqa: E402  (import after env + sys.path setup)


class BaseTest(unittest.TestCase):
    def setUp(self):
        """Reset the temp notebook/config dirs to a freshly-seeded state."""
        if os.path.isdir(nb.DATA_DIR):
            shutil.rmtree(nb.DATA_DIR)
        if os.path.isdir(nb.CONFIG_DIR):
            shutil.rmtree(nb.CONFIG_DIR)
        nb.seed()  # creates notebook/Welcome.md and config/config.json (={})
        self.client = nb.app.test_client()

    # --- AI config fixtures ---------------------------------------------
    def read_ai(self):
        """The stored ai.json document, {} when the file does not exist."""
        try:
            with open(nb.AI_FILE, "r", encoding="utf-8") as f:
                data = json.load(f)
        except (FileNotFoundError, ValueError):
            return {}
        return data if isinstance(data, dict) else {}

    def write_ai(self, data):
        with open(nb.AI_FILE, "w", encoding="utf-8") as f:
            json.dump(data, f)

    def write_acp(self, obj):
        """Store the ACP profiles in config/ai.json, keeping other AI keys.

        A dict becomes a one-entry list (the legacy single-profile shape the
        fixtures were written for); a list is stored as given. Any other
        value is stored verbatim, so a malformed field can be exercised.
        """
        data = self.read_ai()
        data["acp"] = [obj] if isinstance(obj, dict) else obj
        self.write_ai(data)

    def read_acp(self):
        """The raw "acp" value from config/ai.json (any type)."""
        return self.read_ai().get("acp")

    # --- helpers --------------------------------------------------------
    def post(self, path, body):
        return self.client.post(path, json=body)

    def jget(self, path):
        r = self.client.get(path)
        return r.status_code, (r.get_json() if r.is_json else None)

    # --- active side-panel view first-paint helpers ---------------------
    def view_hidden(self, html, view_id):
        """True when the .side-panel-view host data-view=view_id is hidden.

        Fails if the shell ships no such host, so a renamed view id is
        caught rather than silently reported as hidden."""
        m = re.search(r'data-view="%s"[^>]*>' % re.escape(view_id), html)
        self.assertIsNotNone(m, "no side-panel host for view id %r" % view_id)
        return "hidden" in m.group(0)

    def panel_html(self, html, side):
        """The markup inside #side-panel (left) or #aux-panel (right)."""
        panel_id = "side-panel" if side == "left" else "aux-panel"
        m = re.search(r'<aside id="%s"[^>]*>(.*?)</aside>'
                      % re.escape(panel_id), html, re.S)
        self.assertIsNotNone(m, "no #%s in the rendered shell" % panel_id)
        return m.group(1)

    def visible_views(self, html, side):
        """The data-view ids whose hosts are visible inside one panel, in
        document (rail) order."""
        panel = self.panel_html(html, side)
        out = []
        for m in re.finditer(
                r'<div\b[^>]*class="side-panel-view"[^>]*data-view="([^"]+)"[^>]*>',
                panel):
            if "hidden" not in m.group(0):
                out.append(m.group(1))
        return out

    def assert_only_view(self, html, left_active, right_active="outline"):
        """Exactly one host is visible per panel: `left_active` on the left,
        `right_active` on the right. `None` means the side has no active view
        and paints no host at all (secondary-sidebar.md §2.3, §7.5)."""
        for side, active in (("left", left_active), ("right", right_active)):
            expected = [] if active is None else [active]
            self.assertEqual(
                self.visible_views(html, side), expected,
                "%s panel visibility wrong for active view %r"
                % (side, active))
        for view in nb._ACTIVE_VIEWS:
            self.assertEqual(
                self.view_hidden(html, view), view not in (left_active, right_active),
                "view %r visibility wrong for active views %r/%r"
                % (view, left_active, right_active))


class TestIndexAndSeed(BaseTest):
    def test_index_serves_html(self):
        r = self.client.get("/")
        self.assertEqual(r.status_code, 200)
        self.assertIn("viewer", r.get_data(as_text=True))

    def test_index_paints_saved_boot_state(self):
        # The saved chrome must be rendered into the shell itself so the
        # first frame matches the config -- otherwise the browser paints
        # the defaults and visibly reflows once /api/config lands (title
        # text, font size, and pane widths all jump). Regression cover for
        # that flash.
        self.post("/api/config", {
            "theme": "light", "accent": "violet",
            "siteTitle": "My Notes", "siteIcon": "rocket",
            "fontSize": "xlarge",
            "sidebarWidth": 312, "auxPanelWidth": 344,
            "sidebarCollapsed": False, "auxPanelCollapsed": True,
            "wallpaper": "grid", "wallpaperColor": "green",
            "wallpaperIntensity": "bold", "wallpaperScroll": "fixed",
            "sidebarOrder": ["search", "explorer", "not-a-view"],
            "sidebarHidden": ["ai", "not-a-view"],
        })
        html = self.client.get("/").get_data(as_text=True)
        self.assertIn("<title>My Notes</title>", html)
        self.assertIn('data-site-icon="rocket"', html)
        self.assertIn('id="site-favicon" href="/static/icons/site/rocket.svg"', html)
        self.assertIn('id="site-favicon-png"', html)
        self.assertIn('class="brand-icon" src="/static/icons/site/rocket.svg"', html)
        self.assertIn("--font-scale: 1.3", html)
        self.assertIn("--side-panel-width: 312px", html)
        # The activity bar's saved order is on the nav so its first icon pass
        # needs no post-fetch reorder; unknown ids are dropped.
        self.assertIn('data-sidebar-order="search,explorer"', html)
        self.assertIn('data-sidebar-hidden="ai"', html)
        # The aux panel is collapsed -> its width is 0 and it carries the
        # collapsed class, matching what app.js would apply post-fetch.
        self.assertIn("--aux-panel-width: 0px", html)
        self.assertIn('id="aux-panel" aria-label="Right side panel" class="collapsed"', html)
        self.assertIn("wallpaper-grid", html)
        self.assertIn("wallpaper-color-green", html)
        self.assertIn("wallpaper-intensity-bold", html)
        self.assertIn("wallpaper-fixed", html)
        self.assertIn('a="violet"', html)
        self.assertIn("document.body.dataset.accent=a", html)

    def test_index_renders_the_session_picker_hidden_after_the_chip(self):
        # The top-bar session picker ships empty and hidden: the client owns
        # the session model's normalisation, so the shell must not guess a
        # name. The trigger is a menu button for #session-menu, and the menu
        # ships empty and hidden -- sessions.js fills it and moves it to
        # <body>. The bar sits after the workspace chip and before the
        # spacer, and only inside the workspace block: the locked shell has
        # no chip and must not show a session either.
        html = self.client.get("/").get_data(as_text=True)
        chip = html.index('id="workspace-bar"')
        bar = html.index('id="session-bar"')
        spacer = html.index('class="topbar-spacer"')
        self.assertLess(chip, bar)
        self.assertLess(bar, spacer)
        self.assertIn('id="session-bar" class="topbar-session" hidden', html)
        block = html[bar:spacer]
        # The trigger: a button whose accessible name is the sr-only prefix
        # plus the empty name span, wired to the menu it controls (AC2, AC14).
        self.assertIn('<button type="button" id="session-switch" '
                      'class="session-switch"', block)
        self.assertIn('aria-haspopup="menu"', block)
        self.assertIn('aria-expanded="false"', block)
        self.assertIn('aria-controls="session-menu"', block)
        self.assertIn('<span class="sr-only">Session: </span>', block)
        self.assertIn('id="topbar-session-name"></span>', block)
        # The caret and the glyph are decorative; the caret never joins the
        # accessible name.
        self.assertIn('class="topbar-session-caret" aria-hidden="true">'
                      '\u25be</span>', block)
        self.assertIn('class="topbar-session-glyph" aria-hidden="true"', block)
        # The menu is a labelled menu, empty and hidden at first paint.
        self.assertIn('id="session-menu" class="session-menu" hidden', block)
        self.assertIn('id="session-menu-list" class="session-menu-list" '
                      'role="menu"', block)
        self.assertIn('aria-labelledby="session-switch"', block)

    def test_index_defaults_when_config_empty(self):
        # Fresh install: the same defaults app.js's DEFAULTS use, so the
        # first frame is correct even before any config is saved.
        html = self.client.get("/").get_data(as_text=True)
        self.assertIn("<title>Notebook</title>", html)
        self.assertIn("--font-scale: 1.0", html)
        self.assertIn("--side-panel-width: 240px", html)
        self.assertIn("--aux-panel-width: 240px", html)
        self.assertNotIn('id="side-panel" class="collapsed"', html)
        self.assertNotIn('id="aux-panel" aria-label="Right side panel" class="collapsed"', html)
        self.assertIn("wallpaper-none", html)

    def test_boot_state_sanitizes_hostile_config(self):
        # A hand-edited config.json must never inject markup into the
        # shell or produce an out-of-range layout. boot_state() is the
        # allowlist/clamp chokepoint; this exercises it directly with the
        # nasty values a text editor could produce.
        state = nb.boot_state({
            "theme": "<script>alert(1)</script>",
            "accent": "<script>alert(1)</script>",
            "siteTitle": "  <img src=x onerror=alert(1)>  ",
            "fontSize": "' onmouseover='alert(1)",
            "sidebarWidth": "not-a-number",
            "auxPanelWidth": 999999,
            "wallpaper": "javascript:alert(1)",
            "wallpaperColor": "rgb(1,2,3);background:url(javascript:1)",
            "wallpaperIntensity": "nope",
            "wallpaperScroll": "evil",
            "sidebarOrder": ["<script>alert(1)</script>", "ai"],
            "sidebarHidden": ["<script>alert(1)</script>", "ai"],
        })
        self.assertEqual(state["theme"], "auto")
        self.assertEqual(state["accent"], "blue")
        self.assertEqual(state["font_scale"], 1.0)
        self.assertEqual(state["side_panel_width"], 240)   # bad -> default
        self.assertEqual(state["aux_panel_width"], 2000)   # clamped to ceiling
        self.assertEqual(state["sidebar_order"], ["ai"])
        self.assertEqual(state["sidebar_hidden"], ["ai"])
        self.assertEqual(state["wallpaper_classes"],
                         "wallpaper-none wallpaper-intensity-subtle")
        # The hostile strings must be allowlist-rejected, so they never
        # appear in the rendered page. Jinja autoescaping is the second
        # line of defense for the free-text title.
        self.post("/api/config", {
            "theme": "x", "siteTitle": "<script>alert(1)</script>",
            "fontSize": "x", "wallpaper": "x",
        })
        html = self.client.get("/").get_data(as_text=True)
        self.assertNotIn("<script>alert(1)</script>", html)
        self.assertNotIn("javascript:", html)
        # The title is escaped, never emitted as live markup.
        self.assertNotIn("<img src=x", html)

    def test_boot_state_site_icon(self):
        # Default, known and hostile/unknown values all resolve against the
        # allowlist; the URL map follows the id.
        self.assertEqual(nb.boot_state({})["site_icon"], "notebook")
        self.assertEqual(nb.boot_state({})["site_icon_url"],
                         "/static/favicon.svg")
        self.assertEqual(nb.boot_state({"siteIcon": "open-book"})["site_icon_url"],
                         "/static/icons/site/open-book.svg")
        self.assertEqual(nb.boot_state({"siteIcon": "rocket"})["site_icon_url"],
                         "/static/icons/site/rocket.svg")
        for bad in ("banana", "<script>alert(1)</script>", 7, None, ["rocket"]):
            state = nb.boot_state({"siteIcon": bad})
            self.assertEqual(state["site_icon"], "notebook")
            self.assertEqual(state["site_icon_url"], "/static/favicon.svg")

    def test_boot_state_accent(self):
        # Default, every known value and unknown/hostile values all resolve
        # against the allowlist (themes.md AC1).
        self.assertEqual(nb.boot_state({})["accent"], "blue")
        for accent in ("blue", "red", "orange", "yellow", "green", "teal",
                       "violet", "pink"):
            self.assertEqual(nb.boot_state({"accent": accent})["accent"], accent)
        for bad in ("purple", "<script>alert(1)</script>", 7, None, ["pink"]):
            self.assertEqual(nb.boot_state({"accent": bad})["accent"], "blue")

    def test_site_icon_files_and_client_allowlist(self):
        # Every mapped icon file exists and is a standalone, script-free SVG
        # with the shared 64-unit viewBox, no id/width/height, no external
        # reference (href/xlink:href/url()), and no hairline stroke in the
        # site-icon set (site-icon.md AC2).
        for icon in nb._SITE_ICONS:
            url = nb._SITE_ICON_URLS[icon]
            path = os.path.join(ROOT, url.lstrip("/"))
            self.assertTrue(os.path.isfile(path), path)
            root = ET.parse(path).getroot()
            self.assertEqual(root.tag.split("}")[-1], "svg", path)
            self.assertEqual(root.attrib.get("viewBox"), "0 0 64 64", path)
            self.assertNotIn("width", root.attrib, path)
            self.assertNotIn("height", root.attrib, path)
            with open(path, encoding="utf-8") as fh:
                raw = fh.read()
            self.assertNotIn("href", raw, path)
            self.assertNotIn("url(", raw, path)
            site_set = url.startswith("/static/icons/site/")
            for node in root.iter():
                self.assertNotEqual(node.tag.split("}")[-1], "script", path)
                self.assertNotIn("id", node.attrib, path)
                for name, value in node.attrib.items():
                    self.assertNotEqual(name.split("}")[-1], "href", path)
                    self.assertNotIn("url(", value, path)
                stroke_width = node.attrib.get("stroke-width")
                if site_set and stroke_width is not None:
                    self.assertGreaterEqual(float(stroke_width), 1.2, path)
        # All twenty-five site SVGs are precached and the cache version is the
        # bumped one (site-icon.md AC11).
        with open(os.path.join(ROOT, "static/sw.js")) as fh:
            sw = fh.read()
        self.assertIn('const CACHE = "notebook-v56";', sw)
        precache = re.search(r"const PRECACHE = \[(.*?)\];", sw, re.S)
        self.assertIsNotNone(precache)
        for url in nb._SITE_ICON_URLS.values():
            if url.startswith("/static/icons/site/"):
                self.assertIn('"%s"' % url, precache.group(1))
        # The client allowlist and URL map must equal the server's.
        with open(os.path.join(ROOT, "static/js/app.js")) as fh:
            js = fh.read()
        block = re.search(r"const SITE_ICON_IDS = \[(.*?)\];", js, re.S)
        self.assertIsNotNone(block)
        ids = re.findall(r'"([^"]+)"', block.group(1))
        self.assertEqual(tuple(ids), nb._SITE_ICONS)
        for icon, url in nb._SITE_ICON_URLS.items():
            self.assertIn(url, js)

    def test_boot_state_clamps_pane_widths(self):
        # Widths below the drag minimum or above the max are clamped, so a
        # corrupt value can't collapse the layout to an unusable size.
        self.assertEqual(nb.boot_state({"sidebarWidth": 1})["side_panel_width"], 140)
        self.assertEqual(nb.boot_state({"sidebarWidth": 9999})["side_panel_width"], 2000)
        # Collapsed wins over the saved width: the pane is 0 either way.
        self.assertEqual(
            nb.boot_state({"sidebarWidth": 300, "sidebarCollapsed": True})["side_panel_width"], 0)
        self.assertEqual(
            nb.boot_state({"auxPanelWidth": 300, "auxPanelCollapsed": True})["aux_panel_width"], 0)

    def test_boot_state_clamps_explorer_top_height(self):
        # Absent means auto: the var is withheld so the section keeps its
        # content height under the 30 vh cap.
        self.assertIsNone(nb.boot_state({})["explorer_top_height"])
        self.assertEqual(nb.boot_state({"explorerTopHeight": 220})["explorer_top_height"], 220)
        self.assertEqual(nb.boot_state({"explorerTopHeight": 1})["explorer_top_height"], 56)
        self.assertEqual(nb.boot_state({"explorerTopHeight": 999999})["explorer_top_height"], 2000)
        self.assertIsNone(nb.boot_state({"explorerTopHeight": "junk"})["explorer_top_height"])
        self.assertIsNone(nb.boot_state({"explorerTopHeight": None})["explorer_top_height"])
        # NaN, overflow-to-inf, a bool, and a negative all stay inside the
        # allowlist: no inf/nan reaches int(), and nothing paints outside 56.
        self.assertEqual(nb.boot_state({"explorerTopHeight": -5})["explorer_top_height"], 56)
        self.assertEqual(nb.boot_state({"explorerTopHeight": True})["explorer_top_height"], 56)
        self.assertIsNone(
            nb.boot_state({"explorerTopHeight": float("nan")})["explorer_top_height"])
        self.assertIsNone(
            nb.boot_state({"explorerTopHeight": "1e400"})["explorer_top_height"])
        # The saved split reaches the shell, so a reload does not snap.
        self.assertNotIn("--explorer-top-height", self.client.get("/").get_data(as_text=True))
        self.post("/api/config", {"explorerTopHeight": 220})
        html = self.client.get("/").get_data(as_text=True)
        self.assertIn("--explorer-top-height: 220px", html)

    def test_boot_state_sidebar_order(self):
        # Only known view ids survive, duplicates collapse, and a value that
        # is not a list falls back to registration order.
        self.assertEqual(nb.boot_state({})["sidebar_order"], [])
        self.assertEqual(
            nb.boot_state({"sidebarOrder": ["ai", "ai", "explorer", 5, None,
                                            "not-a-view"]})["sidebar_order"],
            ["ai", "explorer"])
        self.assertEqual(
            nb.boot_state({"sidebarOrder": "ai"})["sidebar_order"], [])
        # Hidden views use the same allowlist and de-dupe rule.
        self.assertEqual(nb.boot_state({})["sidebar_hidden"], [])
        self.assertEqual(
            nb.boot_state({"sidebarHidden": ["ai", "ai", "explorer", 5, None,
                                             "not-a-view"]})["sidebar_hidden"],
            ["ai", "explorer"])
        self.assertEqual(
            nb.boot_state({"sidebarHidden": "ai"})["sidebar_hidden"], [])
        # A hidden view cannot be the painted active view: the first visible
        # view on that side in rail order takes over.
        left_views = [v for v in nb._ACTIVE_VIEWS
                      if nb._VIEW_SIDES.get(v, "left") == "left"]
        second_left = left_views[1]
        self.assertEqual(
            nb.boot_state({"activeViewLeft": "search",
                           "sidebarHidden": ["search"]})["active_view_left"],
            "explorer")
        self.assertEqual(
            nb.boot_state({"activeViewLeft": "ai",
                           "sidebarHidden": ["explorer", "ai"]})["active_view_left"],
            second_left)
        self.assertIsNone(
            nb.boot_state({"activeViewLeft": "search",
                           "sidebarHidden": list(left_views)})["active_view_left"])

    def test_boot_state_does_not_leak_content(self):
        # The shell is served before auth, so nothing content-bearing may
        # be embedded. Guard the allowlist so recent/open file lists and
        # bookmarks can never sneak into the page.
        self.post("/api/config", {
            "recentFiles": ["secret/recent.md"],
            "openFiles": ["secret/open.md"],
            "bookmarks": ["secret/bookmark.md"],
            "activeFile": "secret/active.md",
            "lastFile": "secret/last.md",
            "vimrc": "nmap x :!rm -rf /<CR>",
        })
        html = self.client.get("/").get_data(as_text=True)
        for secret in ("secret/recent.md", "secret/open.md",
                       "secret/bookmark.md", "secret/active.md",
                       "secret/last.md"):
            self.assertNotIn(secret, html)

    def test_index_paints_defaults_until_authenticated(self):
        # With auth on, the shell is served before login. An unauthenticated
        # /api/config 401s, so app.js falls back to DEFAULTS -- the server
        # must paint those same defaults, or the first frame (saved values)
        # would visibly reflow to defaults (and leak the saved prefs) once
        # the 401 lands. Once logged in, the saved chrome is embedded so a
        # reload is flash-free.
        import bcrypt as _bcrypt
        # Save the prefs while auth is still off (POST /api/config is
        # admin-gated), then turn auth on for the anonymous check.
        self.post("/api/config", {
            "theme": "dark", "accent": "teal", "siteTitle": "Secret Title",
            "fontSize": "xlarge", "sidebarWidth": 333,
            "sidebarCollapsed": True, "wallpaper": "grid",
        })
        with open(nb.AUTH_FILE, "w", encoding="utf-8") as f:
            json.dump({
                "secret": "x" * 64,
                "admin_password_hash": _bcrypt.hashpw(
                    b"admin-pw-secret", _bcrypt.gensalt(4)).decode(),
            }, f)
        anon = nb.app.test_client()
        html = anon.get("/").get_data(as_text=True)
        self.assertIn("<title>Notebook</title>", html)
        self.assertIn("--font-scale: 1.0", html)
        self.assertIn("--side-panel-width: 240px", html)
        self.assertNotIn("Secret Title", html)
        # No chip and no session picker before login: both live inside the
        # workspace block, which needs a role or auth-off full access.
        self.assertNotIn('id="session-bar"', html)
        self.assertIn("wallpaper-none", html)
        # The saved theme and accent are not secrets; keep them so the login
        # screen matches the user's chosen colours.
        self.assertIn("dark", html)
        self.assertIn('a="teal"', html)
        self.assertIn("document.body.dataset.accent=a", html)
        # After a real login the shell embeds the saved chrome.
        client = nb.app.test_client()
        client.post("/api/login", json={"password": "admin-pw-secret"})
        authed = client.get("/").get_data(as_text=True)
        self.assertIn("<title>Secret Title</title>", authed)
        self.assertIn("--font-scale: 1.3", authed)

    def test_boot_state_carries_the_auth_flag(self):
        # boot-pipeline.md §3.1: <html data-auth> lets the client start its
        # boot without asking /api/auth first. It is a server fact, not a
        # config value, so it must survive the locked render that resets the
        # rest of the shell to defaults.
        self.assertFalse(nb.boot_state({})["auth_enabled"])
        html = self.client.get("/").get_data(as_text=True)
        self.assertIn('data-auth="off"', html)
        import bcrypt as _bcrypt
        with open(nb.AUTH_FILE, "w", encoding="utf-8") as f:
            json.dump({
                "secret": "x" * 64,
                "admin_password_hash": _bcrypt.hashpw(
                    b"admin-pw-secret", _bcrypt.gensalt(4)).decode(),
            }, f)
        locked = nb.app.test_client()
        html = locked.get("/").get_data(as_text=True)
        self.assertIn('data-auth="on"', html)
        # The locked render still withholds the chrome it always withheld.
        self.assertIn('data-role=""', html)
        self.assertNotIn('id="session-bar"', html)
        self.assertNotIn("data-workspaces=", html)
        locked.post("/api/login", json={"password": "admin-pw-secret"})
        html = locked.get("/").get_data(as_text=True)
        self.assertIn('data-auth="on"', html)
        self.assertIn('data-role="admin"', html)

    def test_spa_catch_all_also_paints_boot_state(self):
        # The catch-all route (e.g. /README.md) renders the same shell, so
        # a deep-link reload must not flash either.
        self.post("/api/config", {"fontSize": "large", "siteTitle": "Deep"})
        html = self.client.get("/README.md").get_data(as_text=True)
        self.assertIn("<title>Deep</title>", html)
        self.assertIn("--font-scale: 1.15", html)

    # --- active side-panel view first paint ------------------------------
    def test_index_paints_saved_active_views_per_side(self):
        # Each side's saved active view is first-paint chrome: the shell
        # shows exactly that view in that panel and hides the rest, so an
        # authenticated reload never paints the wrong view.
        self.post("/api/config", {"activeViewLeft": "bookmarks",
                                  "activeViewRight": "outline"})
        html = self.client.get("/").get_data(as_text=True)
        self.assert_only_view(html, "bookmarks", "outline")
        self.assertFalse(self.view_hidden(html, "bookmarks"))
        self.assertTrue(self.view_hidden(html, "explorer"))
        self.assertFalse(self.view_hidden(html, "outline"))

    def test_index_paints_each_saved_left_view(self):
        # Every left-homed view can be the saved first paint.
        left_views = [v for v in nb._ACTIVE_VIEWS
                      if nb._VIEW_SIDES.get(v, "left") == "left"]
        for view in left_views:
            self.post("/api/config", {"activeViewLeft": view})
            html = self.client.get("/").get_data(as_text=True)
            self.assert_only_view(html, view)
            self.assertFalse(self.view_hidden(html, view))

    def test_index_paints_defaults_for_missing_keys(self):
        # No saved keys: Explorer on the left, Outline on the right.
        self.post("/api/config", {})
        html = self.client.get("/").get_data(as_text=True)
        self.assert_only_view(html, "explorer", "outline")

    def test_index_falls_back_per_side_for_bad_active_view(self):
        # Unknown id and non-string values fall back silently to the first
        # visible view on that side, never error or leave the panel empty.
        left_views = [v for v in nb._ACTIVE_VIEWS
                      if nb._VIEW_SIDES.get(v, "left") == "left"]
        for bad in ("gone", 42, None):
            self.post("/api/config", {"activeViewLeft": bad,
                                      "activeViewRight": bad})
            r = self.client.get("/")
            self.assertEqual(r.status_code, 200)
            html = r.get_data(as_text=True)
            self.assert_only_view(html, left_views[0], "outline")

    def test_index_paints_saved_view_in_collapsed_shell(self):
        # Collapse is orthogonal to the active view: each panel stays
        # collapsed at width 0 and still shows its saved view inside.
        self.post("/api/config", {"activeViewLeft": "bookmarks",
                                  "sidebarCollapsed": True,
                                  "auxPanelCollapsed": True})
        html = self.client.get("/").get_data(as_text=True)
        self.assertIn('id="side-panel" class="collapsed"', html)
        self.assertIn("--side-panel-width: 0", html)
        self.assertIn('id="aux-panel" aria-label="Right side panel" class="collapsed"', html)
        self.assertIn("--aux-panel-width: 0", html)
        self.assert_only_view(html, "bookmarks", "outline")

    def test_spa_catch_all_paints_active_views(self):
        # The catch-all route renders the same shell, so a deep-link reload
        # must not flash the wrong view either.
        self.post("/api/config", {"activeViewLeft": "search"})
        root = self.client.get("/").get_data(as_text=True)
        deep = self.client.get("/Welcome.md").get_data(as_text=True)
        self.assert_only_view(root, "search", "outline")
        self.assert_only_view(deep, "search", "outline")

    def test_active_view_not_leaked_until_authenticated(self):
        # The shell is served before login, so an unauthenticated request
        # must paint the defaults and never the saved views. After a real
        # login the reload paints the saved views.
        import bcrypt as _bcrypt
        self.post("/api/config", {"activeViewLeft": "bookmarks",
                                  "activeViewRight": "recent",
                                  "sidebarSide": {"recent": "right"}})
        with open(nb.AUTH_FILE, "w", encoding="utf-8") as f:
            json.dump({
                "secret": "x" * 64,
                "admin_password_hash": _bcrypt.hashpw(
                    b"admin-pw-secret", _bcrypt.gensalt(4)).decode(),
            }, f)
        anon = nb.app.test_client()
        html = anon.get("/").get_data(as_text=True)
        self.assert_only_view(html, "explorer", "outline")
        self.assertTrue(self.view_hidden(html, "bookmarks"))
        client = nb.app.test_client()
        client.post("/api/login", json={"password": "admin-pw-secret"})
        authed = client.get("/").get_data(as_text=True)
        self.assert_only_view(authed, "bookmarks", "recent")

    def test_boot_state_per_side_active_view(self):
        # Each side owns an active id. The saved value survives when it is
        # homed on that side and visible; otherwise the first visible view on
        # that side in rail order takes over, or the side has none.
        state = nb.boot_state({"activeViewLeft": "search",
                               "activeViewRight": "outline"})
        self.assertEqual(state["active_view_left"], "search")
        self.assertEqual(state["active_view_right"], "outline")
        # A left id cannot paint the right panel and vice versa.
        self.assertEqual(
            nb.boot_state({"activeViewRight": "search"})["active_view_right"],
            "outline")

    def test_boot_state_active_view_falls_back_in_rail_order(self):
        # "Rail order" is _ordered_views(cfg): the saved sidebarOrder first,
        # then the registration order. A saved active view that moved to the
        # other side falls back to the first visible view in that order, not
        # to _ACTIVE_VIEWS order.
        state = nb.boot_state({
            "sidebarOrder": ["search", "explorer"],
            "sidebarSide": {"bookmarks": "right"},
            "activeViewLeft": "bookmarks",
        })
        self.assertEqual(state["active_view_left"], "search")
        self.assertEqual(state["views_left"][:2], ["search", "explorer"])
        # Hiding every right-homed view leaves the right side with none.
        state = nb.boot_state({"sidebarHidden": ["outline"],
                               "activeViewRight": "outline"})
        self.assertIsNone(state["active_view_right"])
        self.assertTrue(state["right_empty"])

    def test_boot_state_sidebar_side_validation(self):
        # sidebarSide must be an object; unknown ids and values other than
        # "left"/"right" are dropped. The surviving map is emitted as
        # sidebar_side.
        self.assertEqual(nb.boot_state({})["sidebar_side"], {})
        for bad in ("outline", ["outline"], 5, None):
            self.assertEqual(nb.boot_state({"sidebarSide": bad})["sidebar_side"], {},
                             "sidebarSide=%r must be rejected" % (bad,))
        self.assertEqual(
            nb.boot_state({"sidebarSide": {
                "outline": "left", "explorer": "right",
                "not-a-view": "right", "ai": "middle", "search": 5,
            }})["sidebar_side"],
            {"outline": "left", "explorer": "right"})

    def test_boot_state_aux_width_legacy_fallback_and_clamp(self):
        # auxPanelWidth wins; outlineWidth is the one-release fallback.
        self.assertEqual(
            nb.boot_state({"auxPanelWidth": 300})["aux_panel_width"], 300)
        self.assertEqual(
            nb.boot_state({"outlineWidth": 300})["aux_panel_width"], 300)
        self.assertEqual(
            nb.boot_state({"outlineWidth": 200, "auxPanelWidth": 320})["aux_panel_width"],
            320)
        self.assertEqual(
            nb.boot_state({"outlineWidth": 1})["aux_panel_width"],
            nb._MIN_PANE_WIDTH)
        self.assertEqual(
            nb.boot_state({"outlineWidth": 99999})["aux_panel_width"],
            nb._MAX_PANE_WIDTH)
        # Same fallback for the collapsed flag.
        self.assertTrue(nb.boot_state({"outlineCollapsed": True})["aux_panel_collapsed"])
        self.assertFalse(
            nb.boot_state({"outlineCollapsed": True,
                           "auxPanelCollapsed": False})["aux_panel_collapsed"])

    def test_boot_state_right_empty(self):
        # A side with no visible view takes no rail and no panel. The left
        # rail never takes this state (it carries the action buttons).
        self.assertFalse(nb.boot_state({})["right_empty"])
        self.assertTrue(nb.boot_state({"sidebarHidden": ["outline"]})["right_empty"])
        self.assertTrue(
            nb.boot_state({"sidebarHidden": list(nb._ACTIVE_VIEWS)})["right_empty"])
        self.assertFalse(nb.boot_state({
            "sidebarHidden": ["outline"],
            "sidebarSide": {"recent": "right"},
        })["right_empty"])

    def test_index_paints_outline_in_the_aux_panel(self):
        # AC2: the outline is a normal view host inside #aux-panel and the
        # fixed #outline-pane is gone.
        html = self.client.get("/").get_data(as_text=True)
        self.assertNotIn('id="outline-pane"', html)
        aux = self.panel_html(html, "right")
        self.assertIn('id="outline-view"', aux)
        self.assertIn('data-view="outline"', aux)
        self.assertEqual(self.visible_views(html, "right"), ["outline"])
        self.assertIn('id="outline"', aux)

    def test_every_view_host_rendered_once_and_inside_its_side(self):
        # AC3: every view id appears exactly once as data-view in the
        # rendered page, and each host sits inside the panel its saved side
        # names. A `set()` comparison is not enough: a duplicate breaks every
        # getElementById consumer without changing the set.
        self.post("/api/config", {"sidebarSide": {
            "bookmarks": "right", "outline": "left",
            "recent": "right",
        }})
        html = self.client.get("/").get_data(as_text=True)
        ids = re.findall(r'data-view="([^"]+)"', html)
        for view in nb._ACTIVE_VIEWS:
            self.assertEqual(ids.count(view), 1,
                             "view %r hosted %d times" % (view, ids.count(view)))
        self.assertEqual(set(ids), set(nb._ACTIVE_VIEWS))
        left = self.panel_html(html, "left")
        right = self.panel_html(html, "right")
        self.assertIn('data-view="outline"', left)
        self.assertIn('data-view="bookmarks"', right)
        self.assertIn('data-view="recent"', right)

    def test_view_sides_match_activity_registry(self):
        # AC3: _VIEW_SIDES equals the `side:` values parsed out of the built-in
        # register() calls. A view registered right-homed but absent from
        # _VIEW_SIDES would boot a left first paint for a right-homed view.
        with open(os.path.join(ROOT, "app.py"), encoding="utf-8") as f:
            app_src = f.read()
        m = re.search(r"_ACTIVE_VIEWS\s*=\s*\(([^)]*)\)", app_src)
        self.assertIsNotNone(m, "_ACTIVE_VIEWS tuple not found in app.py")
        allow = set(re.findall(r'"([^"]+)"', m.group(1)))

        with open(os.path.join(ROOT, "static", "js", "activity.js"),
                  encoding="utf-8") as f:
            activity_src = f.read()
        registered = set(re.findall(
            r'(?:NB\.activity\.)?register\(\{\s*id:\s*"([^"]+)"', activity_src))
        self.assertEqual(
            allow, registered,
            "boot_state _ACTIVE_VIEWS and activity.js registry differ "
            "(missing from registry: %s)" % sorted(allow - registered))

        sides = {}
        for rm in re.finditer(r'register\(\{\s*(.*?)\}\)', activity_src, re.S):
            body = rm.group(1)
            idm = re.search(r'id:\s*"([^"]+)"', body)
            sm = re.search(r'side:\s*"(left|right)"', body)
            if idm:
                sides[idm.group(1)] = sm.group(1) if sm else "left"
        declared = {view: side for view, side in sides.items() if side != "left"}
        self.assertEqual(
            nb._VIEW_SIDES, declared,
            "app.py _VIEW_SIDES and activity.js `side:` differ: %r vs %r"
            % (nb._VIEW_SIDES, declared))

    def test_right_rail_contains_only_view_icons(self):
        # AC4: the right rail is view icons only. A duplicated action button
        # would bind the second copy of a getElementById lookup to a dead
        # handler.
        html = self.client.get("/").get_data(as_text=True)
        m = re.search(r'<nav id="activity-bar-right"[^>]*>(.*?)</nav>', html, re.S)
        self.assertIsNotNone(m, "no right activity rail in the rendered shell")
        rail = m.group(1)
        for control in ("activity-settings-btn", "workspace-rail-btn",
                        "activity-graph-btn", "logout-btn",
                        "activity-more-btn"):
            self.assertNotIn(control, rail,
                             "the right rail must not carry #%s" % control)
        # The left rail keeps every one of them.
        left = re.search(r'<nav id="activity-bar"[^>]*>(.*?)</nav>', html, re.S)
        self.assertIsNotNone(left)
        for control in ("activity-graph-btn", "activity-settings-btn",
                        "activity-more-btn"):
            self.assertIn(control, left.group(1))


    def test_seed_creates_welcome_and_empty_config(self):
        self.assertTrue(os.path.isfile(os.path.join(nb.DATA_DIR, "Welcome.md")))
        with open(nb.CONFIG_FILE) as f:
            self.assertEqual(json.load(f), {})

    def test_tree_seeded(self):
        code, data = self.jget("/api/tree")
        self.assertEqual(code, 200)
        names = [n["name"] for n in data["tree"]]
        self.assertIn("Welcome.md", names)

    def test_gated_reads_have_no_store_cache_header(self):
        # The gated read endpoints (tree, file, search, config GET,
        # info) must never be cacheable: a previously-authorized
        # browser holding a cached response would re-display the
        # content after the auth state tightens (e.g. admin enables
        # the viewer password). The server prevents this with
        # `Cache-Control: no-store, private` so the browser drops the
        # response and re-validates with the server.
        from urllib.parse import quote
        for path in ("/api/tree", "/api/ls", "/api/info",
                     "/api/config", "/api/search?q=foo",
                     "/api/file?path=" + quote("Welcome.md"),
                     "/api/todos"):
            r = self.client.get(path)
            self.assertEqual(r.headers.get("Cache-Control"), "no-store, private",
                "missing/incorrect Cache-Control on %s: %r" % (path, r.headers.get("Cache-Control")))

    def test_gated_reads_with_viewer_required_return_401_with_no_content(self):
        # When the viewer password is set and there's no admin session,
        # gated reads return 401 with NO body (the server must not leak
        # the content to an unauthorized client, regardless of caching).
        # The Cache-Control header is still set so the browser doesn't
        # hold onto the 401 (or any prior cached 200) in a way that
        # could re-display content.
        import bcrypt as _bcrypt
        from urllib.parse import quote as _quote
        os.makedirs(nb.CONFIG_DIR, exist_ok=True)
        with open(nb.AUTH_FILE, "w", encoding="utf-8") as f:
            json.dump({
                "secret": "test-secret",
                "admin_password_hash": _bcrypt.hashpw(b"admin-pw", _bcrypt.gensalt(4)).decode(),
                "viewer_password_hash": _bcrypt.hashpw(b"viewer-pw", _bcrypt.gensalt(4)).decode(),
            }, f)
        for path in ("/api/tree", "/api/file?path=" + _quote("Welcome.md"),
                     "/api/search?q=foo", "/api/config", "/api/todos"):
            r = self.client.get(path)
            self.assertEqual(r.status_code, 401,
                "%s should be 401, got %s" % (path, r.status_code))
            # The 401 body is just an error message -- but it must NOT
            # contain the file/tree content the server is protecting.
            body = r.get_data(as_text=True)
            self.assertNotIn("Welcome content", body,
                "%s 401 leaked file content: %r" % (path, body[:200]))
            self.assertNotIn("## One", body,
                "%s 401 leaked note content: %r" % (path, body[:200]))
            self.assertEqual(r.headers.get("Cache-Control"), "no-store, private")

    def test_admin_only_gated_reads_return_401_with_no_content(self):
        # The "admin password set, viewer password NOT set" mode used
        # to leave all read endpoints open with only a cosmetic blur in
        # front of the rendered content. The actual file bodies / tree
        # / search hits were on the wire. After the read-gating policy
        # change, the admin password alone is enough to gate every
        # read; the server must return 401 with no note content in the
        # body, regardless of whether the viewer password is set.
        # This is the regression test for that fix.
        import bcrypt as _bcrypt
        from urllib.parse import quote as _quote
        os.makedirs(nb.CONFIG_DIR, exist_ok=True)
        with open(nb.AUTH_FILE, "w", encoding="utf-8") as f:
            json.dump({
                "secret": "test-secret",
                "admin_password_hash": _bcrypt.hashpw(b"admin-pw", _bcrypt.gensalt(4)).decode(),
                # no viewer_password_hash -- this is the admin-only mode
            }, f)
        for path in ("/api/tree", "/api/file?path=" + _quote("Welcome.md"),
                     "/api/search?q=Welcome", "/api/config", "/api/info",
                     "/api/todos"):
            r = self.client.get(path)
            self.assertEqual(r.status_code, 401,
                "admin-only mode: %s should be 401, got %s" % (path, r.status_code))
            body = r.get_data(as_text=True)
            self.assertNotIn("Welcome content", body,
                "%s 401 leaked file content: %r" % (path, body[:200]))
            self.assertNotIn("## One", body,
                "%s 401 leaked note content: %r" % (path, body[:200]))
            self.assertEqual(r.headers.get("Cache-Control"), "no-store, private")


class TestSpaCatchAll(BaseTest):
    # The notebook is a single-page app: every path that isn't an
    # /api/* route (or a /static/* file served by Flask's built-in
    # static handler) should land on index.html so the boot path
    # can parse the URL as a deep link. This is what makes
    # `http://server/README.md#core-rules` work -- a fresh load of
    # any notebook file path serves the SPA shell, and the frontend
    # opens the file + scrolls to the heading.

    def assert_serves_spa(self, path):
        r = self.client.get(path)
        self.assertEqual(r.status_code, 200,
            f"GET {path} should serve the SPA shell, got {r.status_code}")
        body = r.get_data(as_text=True)
        self.assertIn("viewer", body,
            f"GET {path} should serve index.html (looked for 'viewer')")

    def test_root_serves_spa(self):
        self.assert_serves_spa("/")

    def test_root_file_path_serves_spa(self):
        # The user's bug report URL: a fresh load of /README.md
        # should serve the SPA, not 404.
        self.assert_serves_spa("/README.md")

    def test_subfolder_file_path_serves_spa(self):
        self.assert_serves_spa("/notes/a.md")
        self.assert_serves_spa("/some/deeply/nested/path.md")

    def test_deep_link_with_fragment_serves_spa(self):
        # The browser never sends the fragment to the server (it's a
        # client-only concept), but the test client URL strips it
        # anyway -- what matters is that the path matches the
        # catch-all and the SPA shell is served.
        self.assert_serves_spa("/README.md")

    def test_api_routes_unaffected(self):
        # The catch-all must not shadow /api/*. The BaseTest setUp
        # doesn't configure a viewer password, so /api/config is
        # open (read_login_required only fires when reads are
        # actually gated). Either way, the body must be JSON, not
        # the SPA HTML.
        r = self.client.get("/api/config")
        self.assertEqual(r.status_code, 200)
        self.assertTrue(r.is_json, "/api/config should return JSON, not the SPA shell")

    def test_search_routes_unaffected(self):
        # Same proof: /api/search is read-gated but open by default;
        # the body must be JSON, not the SPA HTML.
        r = self.client.get("/api/search?q=foo")
        self.assertEqual(r.status_code, 200)
        self.assertTrue(r.is_json)


class TestWebAppManifest(BaseTest):
    # iOS builds a Home Screen web clip from the apple-touch-icon link and
    # also probes the two root paths directly. Both must answer with a PNG;
    # the SPA catch-all used to answer with HTML and iOS cached that.

    PNG_MAGIC = b"\x89PNG\r\n\x1a\n"

    def test_apple_touch_icon_route_serves_png(self):
        for path in ("/apple-touch-icon.png", "/apple-touch-icon-precomposed.png"):
            r = self.client.get(path)
            self.assertEqual(r.status_code, 200, path)
            self.assertEqual(r.mimetype, "image/png", path)
            self.assertTrue(r.get_data().startswith(self.PNG_MAGIC), path)
            r.close()

    def test_v4_icons_are_served(self):
        for name in ("apple-touch-icon-v4.png", "icon-192-v4.png",
                     "icon-512-v4.png", "icon-1024-v4.png"):
            r = self.client.get("/static/icons/" + name)
            self.assertEqual(r.status_code, 200, name)
            self.assertEqual(r.mimetype, "image/png", name)
            self.assertTrue(r.get_data().startswith(self.PNG_MAGIC), name)
            r.close()

    def test_index_links_the_v4_icon_and_theme_colour(self):
        body = self.client.get("/").get_data(as_text=True)
        self.assertIn('rel="apple-touch-icon"', body)
        self.assertIn("/static/icons/apple-touch-icon-v4.png", body)
        self.assertIn('name="theme-color"', body)

    def test_manifest_declares_the_v4_icons(self):
        r = self.client.get("/static/manifest.json")
        self.assertEqual(r.status_code, 200)
        m = json.loads(r.get_data(as_text=True))
        self.assertEqual(m["start_url"], "/")
        self.assertEqual(m["scope"], "/")
        self.assertEqual(m["display"], "standalone")
        sizes = {i["sizes"] for i in m["icons"]}
        self.assertIn("192x192", sizes)
        self.assertIn("512x512", sizes)
        self.assertEqual({i["purpose"] for i in m["icons"]}, {"any", "maskable"})
        self.assertTrue(all(i["src"].endswith("-v4.png") for i in m["icons"]))


class TestFileRead(BaseTest):
    def test_read_existing(self):
        code, data = self.jget("/api/file?path=Welcome.md")
        self.assertEqual(code, 200)
        self.assertEqual(data["path"], "Welcome.md")
        self.assertIn("Welcome", data["content"])

    def test_read_missing(self):
        code, _ = self.jget("/api/file?path=nope.md")
        self.assertEqual(code, 404)

    def test_read_invalid_path(self):
        code, _ = self.jget("/api/file?path=../app.py")
        self.assertEqual(code, 400)
        code, _ = self.jget("/api/file?path=/etc/passwd")
        self.assertEqual(code, 400)
        code, _ = self.jget("/api/file?path=notes/../../app.py")
        self.assertEqual(code, 400)

    def test_read_returns_mtime(self):
        code, data = self.jget("/api/file?path=Welcome.md")
        self.assertEqual(code, 200)
        self.assertIsInstance(data.get("mtime"), (int, float))
        self.assertGreater(data["mtime"], 0)

    def test_read_conditional_304_when_unchanged(self):
        code, data = self.jget("/api/file?path=Welcome.md")
        mtime = data["mtime"]
        # Sub-second filesystem timestamps can drift between calls; ask the
        # server for a value that is definitively past any read mtime.
        r = self.client.get("/api/file?path=Welcome.md&ifModifiedSince=%f" % (mtime + 1))
        self.assertEqual(r.status_code, 304)
        self.assertEqual(r.get_data(as_text=True), "")

    def test_read_conditional_falls_through_when_changed(self):
        self.post("/api/file", {"path": "hello.md", "content": "v1"})
        _, d1 = self.jget("/api/file?path=hello.md")
        # Tell the client the file changed a long time ago -> 200 with body.
        r = self.client.get("/api/file?path=hello.md&ifModifiedSince=0")
        self.assertEqual(r.status_code, 200)
        body = r.get_json()
        self.assertEqual(body["content"], "v1")
        self.assertIsInstance(body["mtime"], (int, float))


class TestFileSave(BaseTest):
    def test_save_creates_and_reads_back(self):
        r = self.post("/api/file", {"path": "hello.md", "content": "# Hi"})
        self.assertEqual(r.status_code, 200)
        code, data = self.jget("/api/file?path=hello.md")
        self.assertEqual(code, 200)
        self.assertEqual(data["content"], "# Hi")

    def test_save_overwrites(self):
        self.post("/api/file", {"path": "hello.md", "content": "v1"})
        self.post("/api/file", {"path": "hello.md", "content": "v2"})
        code, data = self.jget("/api/file?path=hello.md")
        self.assertEqual(data["content"], "v2")

    def test_save_missing_parent_rejected(self):
        r = self.post("/api/file", {"path": "nodir/x.md", "content": "x"})
        self.assertEqual(r.status_code, 400)

    def test_save_traversal_rejected(self):
        r = self.post("/api/file", {"path": "../config/config.json", "content": "x"})
        self.assertEqual(r.status_code, 400)
        # config.json must NOT be overwritten
        with open(nb.CONFIG_FILE) as f:
            self.assertEqual(json.load(f), {})

    def test_save_missing_fields(self):
        r = self.post("/api/file", {"path": "x.md"})  # no content
        self.assertEqual(r.status_code, 400)

    def test_concurrent_atomic_writes_do_not_crash_or_tear(self):
        # atomic_write used a FIXED "<path>.tmp" shared by every writer:
        # with two writers in flight, one os.replace consumed the temp
        # file and the other writer died with FileNotFoundError (a 500
        # for a user save), and interleaved open("w")s could publish
        # torn content. The temp name is now unique per write, so
        # concurrent saves to the same target all succeed and every
        # published file is exactly one writer's content.
        import threading

        path = os.path.join(nb.DATA_DIR, "race.md")
        payload = {c: c * 64 * 1024 for c in "ABCDEFGH"}
        errors = []
        barrier = threading.Barrier(len(payload))
        stop = threading.Event()

        def writer(ch):
            try:
                barrier.wait()
                for _ in range(20):
                    nb.atomic_write(path, payload[ch])
            except Exception as exc:   # noqa: BLE001 - record any failure
                errors.append(exc)

        threads = [threading.Thread(target=writer, args=(ch,)) for ch in payload]
        for t in threads:
            t.start()
        for t in threads:
            t.join(timeout=30)
        stop.set()
        self.assertEqual(errors, [], "concurrent atomic_write raised: %r" % errors[:3])
        with open(path) as f:
            final = f.read()
        self.assertIn(final, [payload[c] for c in payload],
                      "published file is torn (not one writer's content)")
        # Normal operation leaves no temp litter behind.
        leftovers = [n for n in os.listdir(nb.DATA_DIR) if ".tmp" in n]
        self.assertEqual(leftovers, [], "leftover temp files: %r" % leftovers)


class TestCreate(BaseTest):
    def test_create_file_and_dir(self):
        r = self.post("/api/create", {"path": "notes", "type": "dir"})
        self.assertEqual(r.status_code, 200)
        r = self.post("/api/create", {"path": "notes/a.md", "type": "file"})
        self.assertEqual(r.status_code, 200)
        self.assertTrue(os.path.isfile(os.path.join(nb.DATA_DIR, "notes", "a.md")))

    def test_create_duplicate_conflict(self):
        self.post("/api/create", {"path": "a.md", "type": "file"})
        r = self.post("/api/create", {"path": "a.md", "type": "file"})
        self.assertEqual(r.status_code, 409)

    def test_create_bad_type(self):
        r = self.post("/api/create", {"path": "x", "type": "weird"})
        self.assertEqual(r.status_code, 400)

    def test_create_traversal_rejected(self):
        r = self.post("/api/create", {"path": "../escape", "type": "dir"})
        self.assertEqual(r.status_code, 400)

    # --- upsert / idempotent create ---------------------------------------
    def test_create_upsert_creates_when_missing(self):
        r = self.post("/api/create", {"path": "new.md", "type": "file",
                                      "upsert": True, "content": "# Seed"})
        self.assertEqual(r.status_code, 200)
        self.assertFalse(r.get_json()["existed"])
        code, data = self.jget("/api/file?path=new.md")
        self.assertEqual(data["content"], "# Seed")

    def test_create_upsert_existing_is_idempotent(self):
        self.post("/api/file", {"path": "a.md", "content": "real content"})
        r = self.post("/api/create", {"path": "a.md", "type": "file",
                                      "upsert": True, "content": "seed"})
        self.assertEqual(r.status_code, 200)
        body = r.get_json()
        self.assertTrue(body["existed"])
        # Existing content must NOT be clobbered by an upsert.
        code, data = self.jget("/api/file?path=a.md")
        self.assertEqual(data["content"], "real content")

    def test_create_upsert_dir(self):
        self.post("/api/create", {"path": "d", "type": "dir"})
        r = self.post("/api/create", {"path": "d", "type": "dir",
                                      "upsert": True})
        self.assertEqual(r.status_code, 200)
        self.assertTrue(r.get_json()["existed"])

    def test_create_upsert_type_mismatch_conflict(self):
        # A file at that path is not a dir and vice versa: still a 409
        # even under upsert, so agents don't silently "ensure" the wrong kind.
        self.post("/api/create", {"path": "thing", "type": "file"})
        r = self.post("/api/create", {"path": "thing", "type": "dir",
                                      "upsert": True})
        self.assertEqual(r.status_code, 409)
        self.post("/api/create", {"path": "d2", "type": "dir"})
        r = self.post("/api/create", {"path": "d2", "type": "file",
                                      "upsert": True})
        self.assertEqual(r.status_code, 409)

    def test_create_upsert_must_be_boolean(self):
        r = self.post("/api/create", {"path": "x.md", "type": "file",
                                      "upsert": "yes"})
        self.assertEqual(r.status_code, 400)


class TestMove(BaseTest):
    def test_move_renames(self):
        self.post("/api/file", {"path": "a.md", "content": "A"})
        r = self.post("/api/move", {"from": "a.md", "to": "b.md"})
        self.assertEqual(r.status_code, 200)
        self.assertFalse(os.path.exists(os.path.join(nb.DATA_DIR, "a.md")))
        self.assertTrue(os.path.exists(os.path.join(nb.DATA_DIR, "b.md")))

    def test_move_into_subdir(self):
        self.post("/api/create", {"path": "sub", "type": "dir"})
        self.post("/api/file", {"path": "a.md", "content": "A"})
        r = self.post("/api/move", {"from": "a.md", "to": "sub/a.md"})
        self.assertEqual(r.status_code, 200)
        self.assertTrue(os.path.isfile(os.path.join(nb.DATA_DIR, "sub", "a.md")))

    def test_move_onto_existing_conflict(self):
        self.post("/api/file", {"path": "a.md", "content": "A"})
        self.post("/api/file", {"path": "b.md", "content": "B"})
        r = self.post("/api/move", {"from": "a.md", "to": "b.md"})
        self.assertEqual(r.status_code, 409)

    def test_move_missing_source(self):
        r = self.post("/api/move", {"from": "nope.md", "to": "x.md"})
        self.assertEqual(r.status_code, 404)

    # --- onConflict modes -------------------------------------------------
    def test_move_skip_conflict_leaves_both_sides_alone(self):
        self.post("/api/file", {"path": "a.md", "content": "A"})
        self.post("/api/file", {"path": "b.md", "content": "B"})
        r = self.post("/api/move", {"from": "a.md", "to": "b.md",
                                    "onConflict": "skip"})
        self.assertEqual(r.status_code, 200)
        self.assertTrue(r.get_json()["skipped"])
        # Nothing changed.
        self.assertTrue(os.path.isfile(os.path.join(nb.DATA_DIR, "a.md")))
        code, data = self.jget("/api/file?path=b.md")
        self.assertEqual(data["content"], "B")

    def test_move_overwrite_conflict_replaces_destination(self):
        self.post("/api/file", {"path": "a.md", "content": "A"})
        self.post("/api/file", {"path": "b.md", "content": "B"})
        r = self.post("/api/move", {"from": "a.md", "to": "b.md",
                                    "onConflict": "overwrite"})
        self.assertEqual(r.status_code, 200)
        self.assertFalse(os.path.exists(os.path.join(nb.DATA_DIR, "a.md")))
        code, data = self.jget("/api/file?path=b.md")
        self.assertEqual(data["content"], "A")

    def test_move_bad_conflict_mode(self):
        r = self.post("/api/move", {"from": "a.md", "to": "b.md",
                                    "onConflict": "merge"})
        self.assertEqual(r.status_code, 400)

    def test_move_onto_itself_rejected(self):
        # Overwrite mode removes the destination first; when source ==
        # destination that destroys the file before the rename happens.
        # Reject outright so the file is never lost.
        self.post("/api/file", {"path": "v.md", "content": "IMPORTANT"})
        r = self.post("/api/move", {"from": "v.md", "to": "v.md",
                                    "onConflict": "overwrite"})
        self.assertEqual(r.status_code, 400)
        code, data = self.jget("/api/file?path=v.md")
        self.assertEqual(data["content"], "IMPORTANT")

    def test_move_case_only_rename_keeps_the_file(self):
        # Emulate a case-insensitive filesystem: the two spellings are one
        # entry. The move must rename in place, never take the conflict
        # branch -- "overwrite" would delete the source first.
        self.post("/api/file", {"path": "Case.md", "content": "IMPORTANT"})
        # A case-insensitive filesystem holds one entry for both spellings;
        # on a case-sensitive one the second file makes the conflict branch
        # reachable, which is what the overwrite call below exercises.
        if not os.path.exists(os.path.join(nb.DATA_DIR, "case.md")):
            self.post("/api/file", {"path": "case.md", "content": "OTHER"})
        with mock.patch.object(nb, "_same_file_ignoring_case",
                               return_value=True), \
             mock.patch.object(nb, "_remove_path") as remove:
            r = self.post("/api/move", {"from": "Case.md", "to": "case.md",
                                        "onConflict": "overwrite"})
        self.assertEqual(r.status_code, 200)
        remove.assert_not_called()
        code, data = self.jget("/api/file?path=case.md")
        self.assertEqual(data["content"], "IMPORTANT")

    def test_move_onto_symlink_target_is_a_conflict(self):
        # A symlink and its target resolve to one inode but are not case
        # variants, so the destination is a real conflict.
        self.post("/api/file", {"path": "a.md", "content": "IMPORTANT"})
        os.symlink(os.path.join(nb.DATA_DIR, "a.md"),
                   os.path.join(nb.DATA_DIR, "l.md"))
        r = self.post("/api/move", {"from": "l.md", "to": "a.md"})
        self.assertEqual(r.status_code, 409)
        code, data = self.jget("/api/file?path=a.md")
        self.assertEqual(data["content"], "IMPORTANT")

    def test_move_onto_symlink_named_like_a_case_variant_conflicts(self):
        # Two directory entries, one inode: the names differ only by case but
        # this is not a case-only rename, so it must not rename over the link.
        self.post("/api/file", {"path": "a.md", "content": "IMPORTANT"})
        os.symlink(os.path.join(nb.DATA_DIR, "a.md"),
                   os.path.join(nb.DATA_DIR, "A.md"))
        r = self.post("/api/move", {"from": "a.md", "to": "A.md"})
        self.assertEqual(r.status_code, 409)
        self.assertTrue(os.path.islink(os.path.join(nb.DATA_DIR, "A.md")))
        code, data = self.jget("/api/file?path=a.md")
        self.assertEqual(data["content"], "IMPORTANT")

    def test_move_same_entry_through_symlinked_parent_rejected(self):
        # real/j.md and link/j.md are one entry. Overwrite would delete it
        # before the rename fails, so the guard must reject it up front.
        self.post("/api/create", {"path": "real", "type": "dir"})
        self.post("/api/file", {"path": "real/j.md", "content": "KEEPME"})
        os.symlink(os.path.join(nb.DATA_DIR, "real"),
                   os.path.join(nb.DATA_DIR, "link"))
        r = self.post("/api/move", {"from": "real/j.md", "to": "link/j.md",
                                    "onConflict": "overwrite"})
        self.assertEqual(r.status_code, 400)
        code, data = self.jget("/api/file?path=real/j.md")
        self.assertEqual(data["content"], "KEEPME")

    def test_move_dir_into_itself_rejected(self):
        # A destination inside the source must not reach the overwrite
        # branch: it deletes the destination subtree before rename() fails.
        self.post("/api/create", {"path": "d", "type": "dir"})
        self.post("/api/create", {"path": "d/sub", "type": "dir"})
        self.post("/api/create", {"path": "d/sub/d", "type": "dir"})
        self.post("/api/file", {"path": "d/sub/d/old.md", "content": "OLD"})
        self.post("/api/file", {"path": "d/keep.md", "content": "KEEP"})
        r = self.post("/api/move", {"from": "d", "to": "d/sub/d",
                                    "onConflict": "overwrite"})
        self.assertEqual(r.status_code, 400)
        self.assertTrue(os.path.isfile(
            os.path.join(nb.DATA_DIR, "d", "sub", "d", "old.md")))
        self.assertTrue(os.path.isfile(
            os.path.join(nb.DATA_DIR, "d", "keep.md")))

    def test_move_to_root_rejected(self):
        # The notebook root is not a valid destination: with overwrite,
        # the conflict resolution would rmtree the whole data tree.
        self.post("/api/file", {"path": "a.md", "content": "A"})
        r = self.post("/api/move", {"from": "a.md", "to": ".",
                                    "onConflict": "overwrite"})
        self.assertEqual(r.status_code, 400)
        self.assertTrue(os.path.isfile(os.path.join(nb.DATA_DIR, "a.md")))
        self.assertTrue(os.path.isfile(os.path.join(nb.DATA_DIR, "Welcome.md")))

    def test_move_symlink_dir_moves_link_not_target(self):
        # A symlinked "directory" must move as a link (mv semantics),
        # never relocate the real target tree it points at.
        target = os.path.join(_TMP, "mv-target")
        os.makedirs(os.path.join(target, "proj"), exist_ok=True)
        with open(os.path.join(target, "proj", "keep.md"), "w") as f:
            f.write("keep")
        os.symlink(target, os.path.join(nb.DATA_DIR, "proj"))
        r = self.post("/api/move", {"from": "proj", "to": "proj2"})
        self.assertEqual(r.status_code, 200)
        self.assertFalse(os.path.lexists(os.path.join(nb.DATA_DIR, "proj")))
        self.assertTrue(os.path.islink(os.path.join(nb.DATA_DIR, "proj2")))
        self.assertTrue(os.path.isfile(os.path.join(target, "proj", "keep.md")),
                        "the link target must not have moved")

    def test_move_dir_overwrite(self):
        self.post("/api/create", {"path": "d1", "type": "dir"})
        self.post("/api/create", {"path": "d2", "type": "dir"})
        self.post("/api/file", {"path": "d1/x.md", "content": "X"})
        self.post("/api/file", {"path": "d2/y.md", "content": "Y"})
        r = self.post("/api/move", {"from": "d1", "to": "d2",
                                    "onConflict": "overwrite"})
        self.assertEqual(r.status_code, 200)
        self.assertFalse(os.path.exists(os.path.join(nb.DATA_DIR, "d1")))
        self.assertTrue(os.path.isfile(os.path.join(nb.DATA_DIR, "d2", "x.md")))
        self.assertFalse(os.path.exists(os.path.join(nb.DATA_DIR, "d2", "y.md")))


class TestCopy(BaseTest):
    def test_copy_file(self):
        self.post("/api/file", {"path": "a.md", "content": "A"})
        r = self.post("/api/copy", {"from": "a.md", "to": "b.md"})
        self.assertEqual(r.status_code, 200)
        # both exist, b has same content
        code, data = self.jget("/api/file?path=b.md")
        self.assertEqual(data["content"], "A")

    def test_copy_dir_recursive(self):
        self.post("/api/create", {"path": "d", "type": "dir"})
        self.post("/api/file", {"path": "d/x.md", "content": "X"})
        r = self.post("/api/copy", {"from": "d", "to": "d2"})
        self.assertEqual(r.status_code, 200)
        self.assertTrue(os.path.isfile(os.path.join(nb.DATA_DIR, "d2", "x.md")))

    def test_copy_same_file_ignoring_case_rejected(self):
        # On a case-insensitive filesystem the destination can be the source
        # under another spelling; "overwrite" would delete the source before
        # the copy. A copy onto itself is rejected without touching anything.
        self.post("/api/file", {"path": "Case.md", "content": "IMPORTANT"})
        with mock.patch.object(nb, "_same_file_ignoring_case",
                               return_value=True):
            r = self.post("/api/copy", {"from": "Case.md", "to": "case.md",
                                        "onConflict": "overwrite"})
        self.assertEqual(r.status_code, 400)
        code, data = self.jget("/api/file?path=Case.md")
        self.assertEqual(data["content"], "IMPORTANT")

    def test_copy_same_entry_through_symlinked_parent_rejected(self):
        # real/j.md and link/j.md are one entry; overwrite would truncate it.
        self.post("/api/create", {"path": "real", "type": "dir"})
        self.post("/api/file", {"path": "real/j.md", "content": "KEEPME"})
        os.symlink(os.path.join(nb.DATA_DIR, "real"),
                   os.path.join(nb.DATA_DIR, "link"))
        r = self.post("/api/copy", {"from": "real/j.md", "to": "link/j.md",
                                    "onConflict": "overwrite"})
        self.assertEqual(r.status_code, 400)
        code, data = self.jget("/api/file?path=real/j.md")
        self.assertEqual(data["content"], "KEEPME")

    def test_copy_symlinked_dir_into_its_target_rejected(self):
        # A symlinked folder cannot be copied as a file; without the guard
        # the overwrite branch deletes the destination before the copy fails.
        self.post("/api/create", {"path": "d", "type": "dir"})
        self.post("/api/create", {"path": "d/sub", "type": "dir"})
        self.post("/api/file", {"path": "d/sub/old.md", "content": "OLD"})
        os.symlink(os.path.join(nb.DATA_DIR, "d"),
                   os.path.join(nb.DATA_DIR, "l"))
        r = self.post("/api/copy", {"from": "l", "to": "d/sub",
                                    "onConflict": "overwrite"})
        self.assertEqual(r.status_code, 400)
        self.assertTrue(os.path.isfile(
            os.path.join(nb.DATA_DIR, "d", "sub", "old.md")))

    def test_copy_dir_into_itself_rejected(self):
        # Overwrite would delete the destination subtree before the copy
        # fails, so a destination inside the source is refused up front.
        self.post("/api/create", {"path": "d", "type": "dir"})
        self.post("/api/create", {"path": "d/sub", "type": "dir"})
        self.post("/api/create", {"path": "d/sub/d", "type": "dir"})
        self.post("/api/file", {"path": "d/sub/d/old.md", "content": "OLD"})
        r = self.post("/api/copy", {"from": "d", "to": "d/sub/d",
                                    "onConflict": "overwrite"})
        self.assertEqual(r.status_code, 400)
        self.assertTrue(os.path.isfile(
            os.path.join(nb.DATA_DIR, "d", "sub", "d", "old.md")))

    def test_copy_onto_existing_conflict(self):
        self.post("/api/file", {"path": "a.md", "content": "A"})
        self.post("/api/file", {"path": "b.md", "content": "B"})
        r = self.post("/api/copy", {"from": "a.md", "to": "b.md"})
        self.assertEqual(r.status_code, 409)

    # --- onConflict modes -------------------------------------------------
    def test_copy_skip_conflict(self):
        self.post("/api/file", {"path": "a.md", "content": "A"})
        self.post("/api/file", {"path": "b.md", "content": "B"})
        r = self.post("/api/copy", {"from": "a.md", "to": "b.md",
                                    "onConflict": "skip"})
        self.assertEqual(r.status_code, 200)
        self.assertTrue(r.get_json()["skipped"])
        code, data = self.jget("/api/file?path=b.md")
        self.assertEqual(data["content"], "B")

    def test_copy_overwrite_conflict(self):
        self.post("/api/file", {"path": "a.md", "content": "A"})
        self.post("/api/file", {"path": "b.md", "content": "B"})
        r = self.post("/api/copy", {"from": "a.md", "to": "b.md",
                                    "onConflict": "overwrite"})
        self.assertEqual(r.status_code, 200)
        code, data = self.jget("/api/file?path=b.md")
        self.assertEqual(data["content"], "A")

    def test_copy_onto_itself_rejected(self):
        # Overwrite removes the destination first; source == destination
        # would truncate the file to zero before copying from the (gone)
        # source. Reject outright so content is never lost.
        self.post("/api/file", {"path": "w.md", "content": "IMPORTANT"})
        r = self.post("/api/copy", {"from": "w.md", "to": "w.md",
                                    "onConflict": "overwrite"})
        self.assertEqual(r.status_code, 400)
        code, data = self.jget("/api/file?path=w.md")
        self.assertEqual(data["content"], "IMPORTANT")

    def test_copy_to_root_rejected(self):
        # The notebook root is not a copyable destination: with
        # overwrite the conflict resolution would delete the whole tree.
        self.post("/api/file", {"path": "b.md", "content": "B"})
        r = self.post("/api/copy", {"from": "b.md", "to": ".",
                                    "onConflict": "overwrite"})
        self.assertEqual(r.status_code, 400)
        self.assertTrue(os.path.isfile(os.path.join(nb.DATA_DIR, "b.md")))
        self.assertTrue(os.path.isfile(os.path.join(nb.DATA_DIR, "Welcome.md")))

    def test_copy_bad_conflict_mode(self):
        r = self.post("/api/copy", {"from": "a.md", "to": "b.md",
                                    "onConflict": "dedupe"})
        self.assertEqual(r.status_code, 400)


class TestPathHelpers(BaseTest):
    def test_symlink_named_like_a_case_variant_is_not_one_entry(self):
        # A symlink and its target are two entries. Treating them as a case
        # variant would rename over the link under onConflict: "error".
        self.post("/api/file", {"path": "a.md", "content": "A"})
        os.symlink(os.path.join(nb.DATA_DIR, "a.md"),
                   os.path.join(nb.DATA_DIR, "A.md"))
        self.assertFalse(nb._same_file_ignoring_case(
            os.path.join(nb.DATA_DIR, "a.md"),
            os.path.join(nb.DATA_DIR, "A.md")))

    def test_hard_link_pair_with_case_names_is_one_file(self):
        # Two hard links share an inode; rename(2) then no-ops on POSIX.
        a = os.path.join(nb.DATA_DIR, "h.md")
        with open(a, "w") as f:
            f.write("H")
        os.link(a, os.path.join(nb.DATA_DIR, "H.md"))
        self.assertTrue(nb._same_file_ignoring_case(
            a, os.path.join(nb.DATA_DIR, "H.md")))

    def test_is_within_ignores_a_shared_prefix(self):
        self.post("/api/create", {"path": "d", "type": "dir"})
        self.post("/api/create", {"path": "dd", "type": "dir"})
        self.assertTrue(nb._is_within(
            os.path.join(nb.DATA_DIR, "d", "x", "y"),
            os.path.join(nb.DATA_DIR, "d")))
        self.assertFalse(nb._is_within(
            os.path.join(nb.DATA_DIR, "dd", "x"),
            os.path.join(nb.DATA_DIR, "d")))

    def test_is_within_follows_a_symlinked_source(self):
        self.post("/api/create", {"path": "d", "type": "dir"})
        os.symlink(os.path.join(nb.DATA_DIR, "d"),
                   os.path.join(nb.DATA_DIR, "l"))
        self.assertTrue(nb._is_within(
            os.path.join(nb.DATA_DIR, "d", "sub"),
            os.path.join(nb.DATA_DIR, "l")))


class TestDelete(BaseTest):
    def test_delete_file(self):
        self.post("/api/file", {"path": "a.md", "content": "A"})
        r = self.post("/api/delete", {"path": "a.md"})
        self.assertEqual(r.status_code, 200)
        self.assertFalse(os.path.exists(os.path.join(nb.DATA_DIR, "a.md")))

    def test_delete_dir(self):
        self.post("/api/create", {"path": "d", "type": "dir"})
        self.post("/api/file", {"path": "d/x.md", "content": "X"})
        r = self.post("/api/delete", {"path": "d"})
        self.assertEqual(r.status_code, 200)
        self.assertFalse(os.path.exists(os.path.join(nb.DATA_DIR, "d")))

    def test_delete_missing(self):
        r = self.post("/api/delete", {"path": "nope.md"})
        self.assertEqual(r.status_code, 404)

    def test_delete_root_rejected(self):
        r = self.post("/api/delete", {"path": ""})
        self.assertEqual(r.status_code, 400)
        r = self.post("/api/delete", {"path": ".."})
        self.assertEqual(r.status_code, 400)

    def test_delete_dot_variants_rejected(self):
        # "." (and spellings that normalise to it) resolve to the notebook
        # root itself; deleting it would wipe every note in one call.
        for probe in (".", "./", "x/..", "sub/.."):
            r = self.post("/api/delete", {"path": probe})
            self.assertEqual(r.status_code, 400, probe)
        self.assertTrue(os.path.isdir(nb.DATA_DIR))
        self.assertTrue(os.path.isfile(os.path.join(nb.DATA_DIR, "Welcome.md")))

    def test_delete_symlink_dir_removes_link_not_target(self):
        # An interior symlink is a link, not a directory: delete must
        # unlink the link (rm semantics) and leave the target's tree
        # untouched -- the target may hold data outside the notebook.
        target = os.path.join(_TMP, "outside-target")
        os.makedirs(os.path.join(target, "important"), exist_ok=True)
        with open(os.path.join(target, "important", "db.txt"), "w") as f:
            f.write("precious")
        link = os.path.join(nb.DATA_DIR, "link")
        os.symlink(target, link)
        r = self.post("/api/delete", {"path": "link"})
        self.assertEqual(r.status_code, 200)
        self.assertFalse(os.path.lexists(link))
        self.assertTrue(os.path.isfile(os.path.join(target, "important", "db.txt")),
                        "delete must not rmtree the symlink target")


class TestSymlinkedDataDir(BaseTest):
    """safe_path()/rel_from() with DATA_DIR itself a symlink.

    The production layout symlinks notebook/ (e.g. to another folder),
    so the lexical/realpath distinction is load-bearing: safe_path()
    must return paths that stay textually under DATA_DIR so boundary
    guards and rel_from() agree with it.
    """

    def setUp(self):
        super().setUp()
        # Re-point the module's DATA_DIR at a symlinked view of the
        # seeded test notebook. seed() already ran in BaseTest.setUp on
        # the real folder; move it behind a symlink and re-seed via the
        # app's own helpers (no route touches DATA_DIR between the two).
        real = nb.DATA_DIR + ".real"
        if os.path.isdir(real):
            shutil.rmtree(real)
        if os.path.isdir(nb.DATA_DIR):
            shutil.move(nb.DATA_DIR, real)
        os.symlink(real, nb.DATA_DIR)

    def tearDown(self):
        # Restore the real dir before the next test's setUp wipes it.
        if os.path.islink(nb.DATA_DIR):
            os.unlink(nb.DATA_DIR)
            real = nb.DATA_DIR + ".real"
            if os.path.isdir(real):
                shutil.move(real, nb.DATA_DIR)
        super().tearDown()

    def test_delete_root_rejected_through_symlink(self):
        # safe_path(".") must return a path the root guard recognises.
        r = self.post("/api/delete", {"path": "."})
        self.assertEqual(r.status_code, 400)
        r = self.post("/api/delete", {"path": "./"})
        self.assertEqual(r.status_code, 400)
        self.assertTrue(os.path.isfile(os.path.join(nb.DATA_DIR, "Welcome.md")))

    def test_ls_reports_clean_relative_paths(self):
        self.post("/api/create", {"path": "sub", "type": "dir"})
        self.post("/api/file", {"path": "sub/a.md", "content": "needle here"})
        r = self.client.get("/api/ls?path=sub")
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.get_json()["path"], "sub")
        r = self.client.get("/api/search?q=needle&file=sub/a.md")
        self.assertEqual(r.status_code, 200)
        data = r.get_json()
        self.assertEqual(data["file"], "sub/a.md")
        self.assertEqual(data["matches"][0]["file"], "sub/a.md")

    def test_move_and_copy_root_rejected(self):
        self.post("/api/file", {"path": "a.md", "content": "A"})
        r = self.post("/api/move", {"from": "a.md", "to": ".",
                                    "onConflict": "overwrite"})
        self.assertEqual(r.status_code, 400)
        self.assertTrue(os.path.isfile(os.path.join(nb.DATA_DIR, "a.md")))
        self.assertTrue(os.path.isfile(os.path.join(nb.DATA_DIR, "Welcome.md")))
        r = self.post("/api/copy", {"from": "a.md", "to": ".",
                                    "onConflict": "overwrite"})
        self.assertEqual(r.status_code, 400)
        self.assertTrue(os.path.isfile(os.path.join(nb.DATA_DIR, "a.md")))


class TestLs(BaseTest):
    """GET /api/ls: non-recursive single-directory listing."""

    def setUp(self):
        super().setUp()
        self.post("/api/create", {"path": "notes", "type": "dir"})
        self.post("/api/file", {"path": "notes/a.md", "content": "A"})
        # Non-markdown file: /api/tree hides it, /api/ls must show it.
        self.post("/api/file", {"path": "notes/attachment.txt",
                                "content": "not markdown"})
        with open(os.path.join(nb.DATA_DIR, ".hidden"), "w") as f:
            f.write("x")

    def _entries(self, qs=""):
        code, data = self.jget("/api/ls" + qs)
        self.assertEqual(code, 200)
        return data

    def test_lists_one_folder_non_recursive_all_types(self):
        data = self._entries("?path=notes")
        self.assertEqual(data["path"], "notes")
        entries = {e["name"]: e for e in data["entries"]}
        # Only this folder's direct children; no recursion happened
        # (there are no subfolders here to leak), and .txt is included.
        self.assertEqual(set(entries), {"a.md", "attachment.txt"})
        self.assertEqual(entries["a.md"]["type"], "file")
        self.assertEqual(entries["attachment.txt"]["size"], len("not markdown"))
        self.assertIsInstance(entries["a.md"]["mtime"], float)

    def test_root_listing_default(self):
        data = self._entries()
        names = {e["name"] for e in data["entries"]}
        self.assertIn("Welcome.md", names)
        self.assertIn("notes", names)
        self.assertNotIn(".hidden", names)   # hidden entries skipped

    def test_dirs_sort_before_files(self):
        self.post("/api/file", {"path": "aaa.md", "content": "A"})
        data = self._entries()
        types = [e["type"] for e in data["entries"]]
        self.assertEqual(types[0], "dir")   # notes first despite name order
        self.assertNotIn("dir", types[1:])

    def test_missing_and_nonfolder_paths(self):
        code, _ = self.jget("/api/ls?path=nope")
        self.assertEqual(code, 404)
        code, _ = self.jget("/api/ls?path=Welcome.md")
        self.assertEqual(code, 404)   # a file is not a folder

    def test_traversal_rejected(self):
        for bad in ("../config", "/etc", "notes/../../etc"):
            r = self.client.get("/api/ls?path=" + bad)
            self.assertEqual(r.status_code, 400)


class TestAppend(BaseTest):
    """POST /api/file/append: atomic O_APPEND writes."""

    def test_append_to_existing_file(self):
        self.post("/api/file", {"path": "log.md", "content": "line1\n"})
        r = self.post("/api/file/append", {"path": "log.md",
                                           "content": "line2\n"})
        self.assertEqual(r.status_code, 200)
        body = r.get_json()
        self.assertEqual(body["appended"], len("line2\n"))
        code, data = self.jget("/api/file?path=log.md")
        self.assertEqual(data["content"], "line1\nline2\n")
        self.assertEqual(body["size"], len("line1\nline2\n"))

    def test_appends_accumulate_in_order(self):
        self.post("/api/file", {"path": "log.md", "content": ""})
        for chunk in ("a", "b", "c"):
            r = self.post("/api/file/append", {"path": "log.md",
                                               "content": chunk})
            self.assertEqual(r.status_code, 200)
        _, data = self.jget("/api/file?path=log.md")
        self.assertEqual(data["content"], "abc")

    def test_append_missing_404_without_create_flag(self):
        r = self.post("/api/file/append", {"path": "nope.md", "content": "x"})
        self.assertEqual(r.status_code, 404)

    def test_append_create_flag_makes_new_file(self):
        # create:true makes the FILE; its parent folder must already
        # exist (same rule as POST /api/file).
        self.post("/api/create", {"path": "journal", "type": "dir"})
        r = self.post("/api/file/append", {"path": "journal/new.md",
                                           "content": "first\n",
                                           "create": True})
        self.assertEqual(r.status_code, 200)
        _, data = self.jget("/api/file?path=journal/new.md")
        self.assertEqual(data["content"], "first\n")

    def test_append_create_with_missing_parent_400(self):
        r = self.post("/api/file/append", {"path": "nodir/x.md",
                                           "content": "x", "create": True})
        self.assertEqual(r.status_code, 400)

    def test_append_traversal_and_type_rejected(self):
        r = self.post("/api/file/append", {"path": "../escape.md",
                                           "content": "x"})
        self.assertEqual(r.status_code, 400)
        r = self.post("/api/file/append", {"path": "x.md", "content": 42})
        self.assertEqual(r.status_code, 400)


class TestEdit(BaseTest):
    """POST /api/edit: all-or-nothing server-side patches."""

    CONTENT = "alpha beta\ngamma delta\nepsilon zeta"

    def setUp(self):
        super().setUp()
        self.post("/api/file", {"path": "patch.md", "content": self.CONTENT})

    def _content(self):
        code, data = self.jget("/api/file?path=patch.md")
        self.assertEqual(code, 200)
        return data["content"]

    def _edit(self, edits, expect=200):
        r = self.post("/api/edit", {"path": "patch.md", "edits": edits})
        self.assertEqual(
            r.status_code, expect,
            "edits %r -> %s: %s" % (edits, r.status_code, r.get_data(as_text=True)))
        return r.get_json() if r.status_code == 200 else None

    def test_append_and_prepend(self):
        self._edit([{"op": "append", "text": "\ntail"},
                    {"op": "prepend", "text": "# Top\n"}])
        self.assertEqual(
            self._content(),
            "# Top\nalpha beta\ngamma delta\nepsilon zeta\ntail")

    def test_find_replace_literal_count(self):
        self._edit([{"op": "find_replace", "find": "a", "replace_with": "@",
                     "count": 2}])
        # Only the first two 'a's replaced; count=0/all would hit many more.
        self.assertTrue(self._content().startswith("@lph@ beta"))

    def test_find_replace_strict_when_no_match(self):
        before = self._content()
        resp = self.post("/api/edit", {"path": "patch.md", "edits": [
            {"op": "find_replace", "find": "absent-text",
             "replace_with": "x"}]})
        self.assertEqual(resp.status_code, 400)
        self.assertIn("no match", resp.get_json()["error"])
        self.assertEqual(self._content(), before)       # untouched

    def test_find_replace_optional_allows_noop(self):
        self._edit([{"op": "find_replace", "find": "absent-text",
                     "replace_with": "x", "optional": True}])
        self.assertEqual(self._content(), self.CONTENT)

    def test_find_replace_regex_backrefs(self):
        self._edit([{"op": "find_replace",
                     "find": r"(\w+) (\w+)", "replace_with": r"\2 \1",
                     "regex": True, "count": 1}])
        self.assertEqual(
            self._content(), "beta alpha\ngamma delta\nepsilon zeta")

    def test_find_replace_ignore_case(self):
        # ignore_case is a regex-mode flag (literal matching uses the
        # global ?case= behaviour instead).
        self._edit([{"op": "find_replace", "find": "gamma",
                     "replace_with": "GAMMA!", "regex": True,
                     "ignore_case": True}])
        self.assertIn("GAMMA! delta", self._content())

    def test_line_insert_before_after(self):
        self._edit([{"op": "line_insert", "after_line": 0, "text": "top"}])
        self._edit([{"op": "line_insert", "after_line": 2, "text": "mid"}])
        self.assertEqual(
            self._content(),
            "top\nalpha beta\nmid\ngamma delta\nepsilon zeta\n")
        self._edit([{"op": "line_insert", "before_line": 2,
                     "text": "pre-alpha"}])
        self.assertEqual(
            self._content(),
            "top\npre-alpha\nalpha beta\nmid\ngamma delta\nepsilon zeta\n")

    def test_line_insert_requires_exactly_one_position(self):
        self._edit([{"op": "line_insert", "text": "x"}], expect=400)
        self._edit([{"op": "line_insert", "text": "x", "after_line": 1,
                     "before_line": 1}], expect=400)
        self.assertEqual(self._content(), self.CONTENT)

    def test_line_replace_range(self):
        self._edit([{"op": "line_replace", "start": 2, "end": 99}],
                   expect=400)   # out of range -> rejected, nothing written
        self._edit([{"op": "line_replace", "start": 2, "end": 3,
                     "text": "replaced\nlines"}])
        self.assertEqual(self._content(),
                         "alpha beta\nreplaced\nlines\n")

    def test_line_delete_range_and_default_end(self):
        # end defaults to start: deleting line 1 removes just that line.
        # The buffer gains the trailing newline line ops normalise in.
        self._edit([{"op": "line_delete", "start": 1}])
        self.assertEqual(self._content(), "gamma delta\nepsilon zeta\n")
        self._edit([{"op": "line_delete", "start": 1, "end": 2}])
        self.assertEqual(self._content(), "")

    def test_batch_is_all_or_nothing(self):
        before = self._content()
        self._edit([
            {"op": "append", "text": "\nok"},
            {"op": "find_replace", "find": "does-not-exist",
             "replace_with": "x"},   # second op fails...
        ], expect=400)
        # ...so even the successful first op must NOT be applied.
        self.assertEqual(self._content(), before)

    def test_unknown_op_and_bad_payloads_rejected(self):
        self._edit([{"op": "teleport"}], expect=400)
        self._edit(["not-an-object"], expect=400)
        r = self.post("/api/edit", {"path": "patch.md", "edits": []})
        self.assertEqual(r.status_code, 400)
        r = self.post("/api/edit", {"path": "patch.md"})
        self.assertEqual(r.status_code, 400)

    def test_edit_missing_file_and_traversal(self):
        r = self.post("/api/edit", {"path": "nope.md",
                                    "edits": [{"op": "append", "text": "x"}]})
        self.assertEqual(r.status_code, 404)
        r = self.post("/api/edit", {"path": "../app.py",
                                    "edits": [{"op": "append", "text": "x"}]})
        self.assertEqual(r.status_code, 400)

    def test_line_ops_normalise_trailing_newline(self):
        # patch.md has no trailing newline; a line op adds one so later
        # inserts can't glue onto the last fragment.
        self._edit([{"op": "line_delete", "start": 3}])
        content = self._content()
        self.assertEqual(content, "alpha beta\ngamma delta\n")
        self.assertTrue(content.endswith("\n"))


class TestSearch(BaseTest):
    def setUp(self):
        super().setUp()
        self.post("/api/file", {"path": "a.md",
            "content": "# A\n\nTODO fix this bug here\n\n## Sub\n\nbody fix this again"})
        self.post("/api/file", {"path": "b.md", "content": "# B\n\nFix This with capitals\n"})

    def _matches(self, q, case=False, **params):
        qs = "q=%s&case=%d" % (q, 1 if case else 0)
        for key, val in params.items():
            if val is True:
                val = "1"
            qs += "&%s=%s" % (key, val)
        code, data = self.jget("/api/search?" + qs)
        self.assertEqual(code, 200)
        return data

    def test_case_insensitive_finds_all(self):
        data = self._matches("fix this")
        files = {m["file"] for m in data["matches"]}
        self.assertIn("a.md", files)
        self.assertIn("b.md", files)
        self.assertGreater(len(data["matches"]), 1)

    def test_case_sensitive_only_exact(self):
        data = self._matches("Fix This", case=True)
        files = {m["file"] for m in data["matches"]}
        self.assertEqual(files, {"b.md"})

    def test_snippet_markers(self):
        data = self._matches("fix this")
        self.assertTrue(any("<<" in m["snippet"] and ">>" in m["snippet"]
                            for m in data["matches"]))
        # line numbers are 1-based and present
        self.assertTrue(all(m["line"] >= 1 for m in data["matches"]))

    def test_empty_query_rejected(self):
        code, _ = self.jget("/api/search?q=")
        self.assertEqual(code, 400)

    # --- regex mode -------------------------------------------------------
    def test_regex_mode_word_boundary(self):
        # \bfix\b matches whole words only: a.md's two hits plus b.md's
        # capitalised "Fix This", but NOT template words like "Fixed" or
        # "--debug" that merely contain the letters.
        data = self._matches(r"\bfix\b", regex=True)
        counts = {}
        for m in data["matches"]:
            counts[m["file"]] = counts.get(m["file"], 0) + 1
        self.assertEqual(counts, {"a.md": 2, "b.md": 1})

    def test_regex_invalid_rejected(self):
        r = self.client.get("/api/search?q=(unclosed&regex=1")
        self.assertEqual(r.status_code, 400)
        self.assertIn("Invalid regex", r.get_json()["error"])

    def test_regex_alternation(self):
        # "TODO" lives in a.md and the starter Syntax.md (which demonstrates
        # the inline todo markers); "capitals" only in b.md.
        data = self._matches(r"todo|capitals", regex=True)
        files = {m["file"] for m in data["matches"]}
        self.assertEqual(files, {"a.md", "b.md", "Syntax.md"})

    def test_regex_respects_case_flag(self):
        # Case-sensitive regex matches only a.md's lowercase "fix this";
        # default insensitive matching also picks up b.md's "Fix This".
        data = self._matches(r"fix this", case=True)
        files = {m["file"] for m in data["matches"]}
        self.assertIn("a.md", files)
        self.assertNotIn("b.md", files)
        data = self._matches(r"FIX THIS")
        self.assertIn("b.md", {m["file"] for m in data["matches"]})

    # --- single-file scope -------------------------------------------------
    def test_file_scope_searches_only_that_file(self):
        code, data = self.jget("/api/search?q=fix%20this&file=a.md")
        self.assertEqual(code, 200)
        self.assertEqual(data.get("file"), "a.md")
        self.assertTrue(data["matches"])
        self.assertEqual({m["file"] for m in data["matches"]}, {"a.md"})

    def test_file_scope_missing_and_invalid(self):
        r = self.client.get("/api/search?q=x&file=nope.md")
        self.assertEqual(r.status_code, 404)
        r = self.client.get("/api/search?q=x&file=../app.py")
        self.assertEqual(r.status_code, 400)

    # --- glob filter -------------------------------------------------------
    def test_glob_filters_files_scanned(self):
        from urllib.parse import quote
        _, full = self.jget("/api/search?q=" + quote("fix this"))
        self.assertGreaterEqual(len(full["matches"]), 2)
        _, only_b = self.jget("/api/search?q=" + quote("fix this") + "&glob=b*")
        self.assertEqual({m["file"] for m in only_b["matches"]}, {"b.md"})
        _, none_ = self.jget("/api/search?q=" + quote("fix this") + "&glob=nope*")
        self.assertEqual(none_["matches"], [])
        self.assertFalse(none_["truncated"])

    # --- caps ----------------------------------------------------------------
    def test_per_file_cap_override(self):
        # a.md contains two "fix this" hits; default cap is 20 so both
        # come back. perFile=1 must return exactly one from that file.
        _, full = self.jget("/api/search?q=fix%20this")
        in_a = [m for m in full["matches"] if m["file"] == "a.md"]
        self.assertEqual(len(in_a), 2)
        _, capped = self.jget("/api/search?q=fix%20this&perFile=1")
        in_a_capped = [m for m in capped["matches"] if m["file"] == "a.md"]
        self.assertEqual(len(in_a_capped), 1)

    def test_total_limit_override_truncates(self):
        _, data = self.jget("/api/search?q=fix%20this&limit=1")
        self.assertEqual(len(data["matches"]), 1)
        self.assertTrue(data["truncated"])

    def test_bad_caps_rejected(self):
        r = self.client.get("/api/search?q=x&limit=abc")
        self.assertEqual(r.status_code, 400)
        r = self.client.get("/api/search?q=x&perFile=abc")
        self.assertEqual(r.status_code, 400)

    # --- ordering --------------------------------------------------------------
    def test_order_count_desc_most_matches_first(self):
        # a.md has 2 hits, b.md has 1 -> with order=count desc, a first.
        _, data = self.jget("/api/search?q=fix%20this&order=count&desc=1")
        files = [m["file"] for m in data["matches"]]
        self.assertEqual(files[0], "a.md")

    def test_order_mtime_desc_newest_first(self):
        # Stamp explicit mtimes so the assertion is deterministic:
        # a.md older than b.md -> desc puts b's match first. a.md has
        # two hits for this query, b.md one.
        base = time.time()
        os.utime(os.path.join(nb.DATA_DIR, "a.md"), (base - 1000, base - 1000))
        os.utime(os.path.join(nb.DATA_DIR, "b.md"), (base, base))
        _, data = self.jget("/api/search?q=fix%20this&order=mtime&desc=1")
        self.assertEqual([m["file"] for m in data["matches"]],
                         ["b.md", "a.md", "a.md"])
        _, asc = self.jget("/api/search?q=fix%20this&order=mtime")
        self.assertEqual([m["file"] for m in asc["matches"]],
                         ["a.md", "a.md", "b.md"])

    def test_order_path_groups_files(self):
        _, data = self.jget("/api/search?q=fix%20this&order=path")
        files = [m["file"] for m in data["matches"]]
        self.assertEqual(files, sorted(files, key=str.lower))

    def test_order_invalid_rejected(self):
        r = self.client.get("/api/search?q=x&order=size")
        self.assertEqual(r.status_code, 400)

    # --- unique mode (AC6-AC12, AC22-AC24) --------------------------------
    def _write(self, path, content):
        r = self.post("/api/file", {"path": path, "content": content})
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))

    def test_hidden_directories_are_not_scanned(self):
        # The tree hides dot-directories; search must not surface notes the
        # user cannot browse.
        self._write("visible.md", "zzhidden\n")
        os.makedirs(os.path.join(nb.DATA_DIR, ".trash"), exist_ok=True)
        self._write(".trash/gone.md", "zzhidden\n")
        data = self._matches("zzhidden")
        self.assertEqual([m["file"] for m in data["matches"]], ["visible.md"])
        data = self._matches("zzhidden", unique=1)
        self.assertEqual([m["file"] for m in data["matches"]], ["visible.md"])

    def test_unique_one_row_per_note_exact_count_and_first_hit(self):
        # AC6/AC10/AC22/AC23: two notes, one with 3 hits (two on one line),
        # one with a single hit. Unique returns one bundle per path; the
        # count is every occurrence and line/col/snippet describe the first.
        self._write("line.md", "zzline zzline\n\nzzline\n")
        self._write("one.md", "zzline\n")
        data = self._matches("zzline", unique=1)
        self.assertFalse(data["truncated"])
        self.assertFalse(data["perFileTruncated"])
        self.assertEqual(len(data["matches"]), 2)
        by_file = {m["file"]: m for m in data["matches"]}
        self.assertEqual(set(by_file), {"line.md", "one.md"})
        first = by_file["line.md"]
        self.assertEqual(first["count"], 3)
        self.assertEqual(first["line"], 1)
        self.assertEqual(first["col"], 1)
        self.assertEqual(first["snippet"].count("<<"), 1)
        self.assertIn("<<zzline>>", first["snippet"])
        self.assertEqual(by_file["one.md"]["count"], 1)

    def test_unique_two_hits_on_one_line_counts_two(self):
        # AC6: two occurrences on one line are two matches, one row.
        self._write("pair.md", "zztwo zztwo\n")
        data = self._matches("zztwo", unique=1)
        self.assertEqual(len(data["matches"]), 1)
        hit = data["matches"][0]
        self.assertEqual(hit["file"], "pair.md")
        self.assertEqual(hit["count"], 2)
        self.assertEqual(hit["line"], 1)
        self.assertEqual(hit["col"], 1)
        self.assertEqual(hit["snippet"].count("<<"), 1)

    def test_unique_per_file_cap_ignored_and_count_uncapped(self):
        # AC9/AC22: perFile is ignored in unique mode; the count is the true
        # number of occurrences even above the every-match per-file cap.
        self._write("many.md", "zzmany\n" * 25)
        data = self._matches("zzmany", unique=1, perFile=1)
        self.assertEqual(len(data["matches"]), 1)
        hit = data["matches"][0]
        self.assertEqual(hit["file"], "many.md")
        self.assertEqual(hit["count"], 25)
        self.assertFalse(data["perFileTruncated"])
        self.assertFalse(data["truncated"])

    def test_unique_order_count_desc_limit_caps_notes(self):
        # AC8: ordering runs over the full note set before the note cap, so
        # the two highest-count notes survive limit=2 and the third is gone.
        self._write("c1.md", "zzrank\n")
        self._write("c2.md", "zzrank\n" * 2)
        self._write("c3.md", "zzrank\n" * 3)
        data = self._matches("zzrank", unique=1, order="count", desc=1, limit=2)
        self.assertEqual([m["file"] for m in data["matches"]], ["c3.md", "c2.md"])
        self.assertEqual([m["count"] for m in data["matches"]], [3, 2])
        self.assertTrue(data["truncated"])
        self.assertNotIn("c1.md", {m["file"] for m in data["matches"]})
        # limit above the note count clears truncated.
        data = self._matches("zzrank", unique=1, order="count", desc=1, limit=3)
        self.assertFalse(data["truncated"])

    def test_unique_order_mtime_and_count_tiebreak_path(self):
        # AC7: unique honours order=mtime&desc=1 and uses path A-Z as the
        # deterministic tie-break for equal counts.
        self._write("zzold.md", "zzorder\n")
        self._write("zznew.md", "zzorder\n")
        base = time.time()
        os.utime(os.path.join(nb.DATA_DIR, "zzold.md"), (base - 1000, base - 1000))
        os.utime(os.path.join(nb.DATA_DIR, "zznew.md"), (base, base))
        data = self._matches("zzorder", unique=1, order="mtime", desc=1)
        self.assertEqual([m["file"] for m in data["matches"]],
                         ["zznew.md", "zzold.md"])
        data = self._matches("zzorder", unique=1, order="mtime")
        self.assertEqual([m["file"] for m in data["matches"]],
                         ["zzold.md", "zznew.md"])
        # Both notes have one hit: count desc must fall back to path A-Z.
        data = self._matches("zzorder", unique=1, order="count", desc=1)
        self.assertEqual([m["file"] for m in data["matches"]],
                         ["zznew.md", "zzold.md"])
        data = self._matches("zzorder", unique=1, order="path")
        self.assertEqual([m["file"] for m in data["matches"]],
                         ["zznew.md", "zzold.md"])

    def test_every_match_per_file_cap_disclosure_and_unique_false(self):
        # AC11/AC12: every-match mode flags a clipped file; unique mode
        # returns perFileTruncated false because the per-file cap is ignored.
        self._write("many.md", "zzcap\n" * 25)
        data = self._matches("zzcap")
        self.assertEqual(len(data["matches"]), 20)
        self.assertTrue(data["perFileTruncated"])
        self.assertFalse(data["truncated"])
        data = self._matches("zzcap", perFile=1)
        self.assertEqual(len(data["matches"]), 1)
        self.assertTrue(data["perFileTruncated"])
        data = self._matches("zzcap", unique=1, perFile=1)
        self.assertFalse(data["perFileTruncated"])
        self.assertEqual(data["matches"][0]["count"], 25)
        # A file under the cap never sets the flag.
        data = self._matches("fix this")
        self.assertFalse(data["perFileTruncated"])

    def test_legacy_response_unchanged_when_unique_absent_or_zero(self):
        # AC12: unique absent and unique=0 are the same legacy shape; count
        # is additive-only and never appears without unique=1.
        absent = self._matches("fix this")
        zero = self._matches("fix this", unique=0)
        self.assertEqual(absent, zero)
        self.assertEqual(set(absent),
                         {"query", "matches", "truncated", "perFileTruncated",
                          "timedOut"})
        self.assertTrue(absent["matches"])
        self.assertTrue(all("count" not in m for m in absent["matches"]))
        self.assertFalse(absent["perFileTruncated"])

    def test_unique_paths_differing_only_by_case_not_merged(self):
        # AC24: the dedupe key is the exact relative path string.
        if os.path.normcase("CaseTwin.md") == os.path.normcase("casetwin.md"):
            self.skipTest("case-insensitive filesystem cannot hold both paths")
        self._write("CaseTwin.md", "zztwin\n")
        self._write("casetwin.md", "zztwin\n")
        data = self._matches("zztwin", unique=1)
        self.assertEqual(len(data["matches"]), 2)
        self.assertEqual({m["file"] for m in data["matches"]},
                         {"CaseTwin.md", "casetwin.md"})

    def test_unique_invalid_input_still_rejected(self):
        # Invalid input keeps the current 400 shapes in unique mode.
        for qs in ("q=x&unique=1&order=size",
                   "q=x&unique=1&limit=abc",
                   "q=x&unique=1&perFile=abc",
                   "q=x&unique=1&file=../app.py",
                   "q=&unique=1"):
            r = self.client.get("/api/search?" + qs)
            self.assertEqual(r.status_code, 400, qs)

    # --- name mode (basename search) --------------------------------------
    def _name_files(self, q, **params):
        data = self._matches(q, name=1, **params)
        self.assertFalse(data["perFileTruncated"])
        self.assertTrue(all(set(m) == {"file"} for m in data["matches"]))
        return [m["file"] for m in data["matches"]]

    def test_name_matches_basename_not_content(self):
        # A token in a note's body but in no basename returns nothing; the
        # same token in the basename returns that note once, with {file} only.
        self._write("weekly-review.md", "nothing relevant in the body\n")
        self._write("body-only.md", "weekly review notes in the body\n")
        self.assertEqual(self._name_files("weekly-review"), ["weekly-review.md"])
        self.assertEqual(self._name_files("relevant"), [])
        self.assertEqual(self._name_files("body-only.md"), ["body-only.md"])

    def test_name_case_and_regex_apply_to_basename(self):
        self._write("NameCase-Report.md", "zz\n")
        self.assertIn("NameCase-Report.md", self._name_files("namecase"))
        self.assertNotIn("NameCase-Report.md",
                         self._name_files("namecase", case=1))
        self.assertIn("NameCase-Report.md",
                      self._name_files("NameCase", case=1))
        self._write("regextarget-42.md", "zz\n")
        self.assertEqual(self._name_files(r"regextarget-\d\d", regex=1),
                         ["regextarget-42.md"])
        # Without regex the same text is a literal substring and misses.
        self.assertEqual(self._name_files(r"regextarget-\d\d"), [])
        self.assertEqual(self._name_files(r"REGEXTARGET-\d\d", regex=1,
                                          case=1), [])

    def test_name_limit_caps_notes_and_truncated(self):
        for suffix in ("a", "b", "c"):
            self._write("capname-%s.md" % suffix, "zz\n")
        self.assertEqual(len(self._name_files("capname", limit=2)), 2)
        self.assertTrue(self._matches("capname", name=1,
                                      limit=2)["truncated"])
        data = self._matches("capname", name=1, limit=3)
        self.assertEqual(len(data["matches"]), 3)
        self.assertFalse(data["truncated"])

    def test_name_order_path_mtime_and_count(self):
        self._write("zorder-b.md", "zz\n")
        self._write("zorder-a.md", "zz\n")
        base = time.time()
        os.utime(os.path.join(nb.DATA_DIR, "zorder-a.md"),
                 (base - 1000, base - 1000))
        os.utime(os.path.join(nb.DATA_DIR, "zorder-b.md"), (base, base))
        self.assertEqual(self._name_files("zorder", order="path"),
                         ["zorder-a.md", "zorder-b.md"])
        self.assertEqual(self._name_files("zorder", order="path", desc=1),
                         ["zorder-b.md", "zorder-a.md"])
        self.assertEqual(self._name_files("zorder", order="mtime", desc=1),
                         ["zorder-b.md", "zorder-a.md"])
        self.assertEqual(self._name_files("zorder", order="mtime"),
                         ["zorder-a.md", "zorder-b.md"])
        # Every note counts once, so count ordering is path ordering.
        self.assertEqual(self._name_files("zorder", order="count"),
                         self._name_files("zorder", order="path"))
        self.assertEqual(self._name_files("zorder", order="count", desc=1),
                         self._name_files("zorder", order="path", desc=1))

    def test_name_glob_and_file_scope(self):
        self._write("globname-a.md", "zz\n")
        self._write("globname-b.md", "zz\n")
        self.assertEqual(self._name_files("globname", glob="globname-a*"),
                         ["globname-a.md"])
        self.assertEqual(self._name_files("globname", glob="nope*"), [])
        self.assertEqual(self._name_files("globname-a", file="globname-a.md"),
                         ["globname-a.md"])
        data = self._matches("globname-a", name=1, file="globname-b.md")
        self.assertEqual(data["matches"], [])
        self.assertEqual(data.get("file"), "globname-b.md")

    def test_name_absent_keeps_content_search(self):
        # The basename token does not occur in the body, so the default
        # content search sees nothing while name mode finds the note.
        self._write("contentonly-token.md", "plain body\n")
        data = self._matches("contentonly-token")
        self.assertEqual(data["matches"], [])
        self.assertFalse(data["truncated"])
        self.assertEqual(self._name_files("contentonly-token"),
                         ["contentonly-token.md"])

    def test_name_invalid_input_still_rejected(self):
        for qs in ("q=x&name=1&order=size",
                   "q=x&name=1&limit=abc",
                   "q=&name=1",
                   "q=x&name=1&file=../app.py"):
            r = self.client.get("/api/search?" + qs)
            self.assertEqual(r.status_code, 400, qs)


class TestScanTimeout(BaseTest):
    """Both filesystem walks run under a wall-clock deadline.

    A workspace can be any local folder, so /api/search and /api/graph must
    not spend unbounded time scanning one. The budget is read at request
    time, so patching the module constant to 0 forces expiry.
    """

    def setUp(self):
        super().setUp()
        self.post("/api/file", {"path": "a.md", "content": "# A\n\nfix this\n"})

    def _with_zero_budget(self, path):
        with mock.patch.object(nb, "SCAN_TIMEOUT_SECONDS", 0):
            return self.client.get(path)

    def test_search_reports_a_timed_out_scan(self):
        r = self._with_zero_budget("/api/search?q=fix")
        self.assertEqual(r.status_code, 200)
        data = r.get_json()
        self.assertTrue(data["timedOut"])
        self.assertEqual(data["matches"], [])

    def test_search_reports_timed_out_in_every_mode(self):
        for extra in ("", "&unique=1", "&name=1", "&file=a.md"):
            r = self._with_zero_budget("/api/search?q=a" + extra)
            self.assertEqual(r.status_code, 200, extra)
            self.assertIn("timedOut", r.get_json(), extra)

    def test_search_without_pressure_is_not_timed_out(self):
        code, data = self.jget("/api/search?q=fix")
        self.assertEqual(code, 200)
        self.assertFalse(data["timedOut"])
        self.assertTrue(data["matches"])

    def test_graph_returns_504_on_a_timed_out_scan(self):
        r = self._with_zero_budget("/api/graph")
        self.assertEqual(r.status_code, 504)
        body = r.get_json()
        self.assertEqual(body["code"], "timeout")
        self.assertNotIn("nodes", body)


class TestGraph(BaseTest):
    """The /api/graph endpoint scans .md files for [[wikilinks]] and
    standard [text](x.md) links and returns nodes + edges for the
    frontend's force-directed graph view."""

    def setUp(self):
        super().setUp()
        # Three files that link to each other so the graph has edges.
        #   index.md  -> [[Welcome]] (wikilink by stem)
        #              -> [notes](notes/a.md) (relative markdown link)
        #   notes/a.md -> [[index]] (wikilink by stem, no extension)
        #   notes/b.md -> (no links, should still appear as an orphan node)
        os.makedirs(os.path.join(nb.DATA_DIR, "notes"), exist_ok=True)
        self.post("/api/file", {"path": "index.md",
            "content": "# Index\n\nSee [[Welcome]] and [notes](notes/a.md).\n"})
        self.post("/api/file", {"path": "notes/a.md",
            "content": "# A\n\nBack to [[index]].\n"})
        self.post("/api/file", {"path": "notes/b.md",
            "content": "# B\n\nNo links here.\n"})

    def _graph(self):
        code, data = self.jget("/api/graph")
        self.assertEqual(code, 200)
        return data

    def test_returns_all_files_as_nodes(self):
        data = self._graph()
        ids = {n["id"] for n in data["nodes"]}
        # The template ships README.md, Syntax.md, Welcome.md; the test
        # adds index.md, notes/a.md, notes/b.md. Assert the test files are
        # present (a subset check) rather than exact equality so the
        # test doesn't break on template changes.
        self.assertTrue({"index.md", "notes/a.md", "notes/b.md"}.issubset(ids))

    def test_nodes_carry_name_and_degree(self):
        data = self._graph()
        for n in data["nodes"]:
            self.assertIn("name", n)
            self.assertIn("links", n)
            self.assertIsInstance(n["links"], int)
        # Welcome.md is linked from index.md via [[Welcome]] -> degree 1
        welcome = next(n for n in data["nodes"] if n["id"] == "Welcome.md")
        self.assertEqual(welcome["links"], 1)
        # notes/b.md has no links in or out -> degree 0
        b = next(n for n in data["nodes"] if n["id"] == "notes/b.md")
        self.assertEqual(b["links"], 0)

    def test_wikilink_in_same_folder_creates_edge(self):
        data = self._graph()
        pairs = {(e["source"], e["target"]) for e in data["edges"]}
        # index.md links to [[Welcome]] in its own folder.
        # Edges are stored sorted by id; "Welcome.md" < "index.md"
        self.assertIn(("Welcome.md", "index.md"), pairs)

    def test_relative_markdown_link_creates_edge(self):
        data = self._graph()
        pairs = {(e["source"], e["target"]) for e in data["edges"]}
        # index.md links to notes/a.md via [notes](notes/a.md)
        self.assertIn(("index.md", "notes/a.md"), pairs)

    def test_wikilink_without_extension_resolves(self):
        # notes/a.md links to [[../index]]: one folder up, extension
        # optional, so a sibling-folder path resolves.
        self.post("/api/file", {"path": "notes/a.md", "content": (
            "# A\n\nBack to [[../index]].\n")})
        data = self._graph()
        pairs = {(e["source"], e["target"]) for e in data["edges"]}
        self.assertIn(("index.md", "notes/a.md"), pairs)

    def test_root_target_resolves_from_any_folder(self):
        # A leading "/" means the notebook root, so a note in a subfolder
        # reaches a root note without counting "../" segments.
        self.post("/api/file", {"path": "notes/a.md", "content": (
            "# A\n\nSee [[/index]] and [[/notes/b]].\n")})
        data = self._graph()
        pairs = {(e["source"], e["target"]) for e in data["edges"]}
        self.assertIn(("index.md", "notes/a.md"), pairs)
        self.assertIn(("notes/a.md", "notes/b.md"), pairs)

    def test_relative_path_to_sibling_resolves(self):
        # "the file next to this one" must resolve in every form. Each
        # form lives in its own note so one broken form can't be masked
        # by another form resolving to the same edge.
        self.post("/api/file", {"path": "notes/sib.md", "content": "# Sib\n"})
        forms = {
            "notes/dot.md": "[[./sib]]",
            "notes/bare.md": "[[sib]]",
            "notes/slash.md": "[[/notes/sib]]",
            "notes/stem.md": "[[sib.md]]",
            "notes/md.md": "[sib](sib.md)",
        }
        for rel, link in forms.items():
            self.post("/api/file", {"path": rel, "content": "# X\n\n" + link + "\n"})
        data = self._graph()
        pairs = {(e["source"], e["target"]) for e in data["edges"]}
        for rel in forms:
            self.assertIn(frozenset((rel, "notes/sib.md")),
                          {frozenset(p) for p in pairs}, rel)

    def test_bare_name_never_resolves_outside_its_folder(self):
        # A bare name is a path relative to the linking file's folder; it
        # never searches the notebook, even when one other note has the
        # same stem.
        known = {"notes/a.md", "notes/b.md", "other/b.md"}
        self.assertEqual(nb._normalise_link("b", "notes/a.md", known),
                         "notes/b.md")
        self.assertIsNone(nb._normalise_link("b", "third/c.md", known))
        # An explicit root path is how a note in another folder is named.
        self.assertEqual(nb._normalise_link("/other/b", "notes/a.md", known),
                         "other/b.md")

    def test_root_and_escaping_targets(self):
        known = {"notes/a.md", "b.md"}
        # A leading "/" is the notebook root.
        self.assertEqual(nb._normalise_link("/b.md", "notes/a.md", known),
                         "b.md")
        self.assertEqual(nb._normalise_link("/notes/a", "notes/a.md", known),
                         "notes/a.md")
        # ".." that stays inside the notebook resolves.
        self.assertEqual(nb._normalise_link("../b", "notes/a.md", known),
                         "b.md")
        # Climbing above the root, or naming no note, resolves to nothing.
        for target in ("/nowhere.md", "../../x.md", "../../x"):
            self.assertIsNone(
                nb._normalise_link(target, "notes/a.md", known), target)

    def test_wikilink_label_creates_edge(self):
        # [[Target|label]] names Target; the graph needs the edge too.
        self.post("/api/file", {"path": "labeled.md", "content": (
            "# Labeled\n\nSee [[Welcome|the welcome note]].\n")})
        data = self._graph()
        pairs = {(e["source"], e["target"]) for e in data["edges"]}
        self.assertIn(("Welcome.md", "labeled.md"), pairs)

    def test_relative_markdown_link_from_subfolder(self):
        # [b](b.md) inside notes/a.md points at notes/b.md, matching the
        # wikilink rule for the same path.
        self.post("/api/file", {"path": "notes/a.md", "content": (
            "# A\n\nSee [b](b.md).\n")})
        data = self._graph()
        pairs = {(e["source"], e["target"]) for e in data["edges"]}
        self.assertIn(("notes/a.md", "notes/b.md"), pairs)

    def test_self_link_dropped(self):
        # Write a file that links to itself; the edge should not appear.
        self.post("/api/file", {"path": "self.md",
            "content": "# Self\n\n[[self]] link to me.\n"})
        data = self._graph()
        for e in data["edges"]:
            self.assertNotEqual(e["source"], e["target"])

    def test_edges_undirected_dedup(self):
        # index.md -> Welcome.md and if Welcome.md also linked to index.md,
        # only one edge should exist. The dedup is by frozenset({src, dst}).
        self.post("/api/file", {"path": "Welcome.md",
            "content": "# Welcome\n\nLink to [[index]] and [a](notes/a.md).\n"})
        data = self._graph()
        pairs = {(e["source"], e["target"]) for e in data["edges"]}
        # Only one edge between index.md and Welcome.md regardless of
        # direction of the link.
        self.assertEqual(
            sum(1 for s, t in pairs
                if {s, t} == {"index.md", "Welcome.md"}), 1)

    def test_link_to_nonexistent_file_dropped(self):
        # A link to a file that doesn't exist should not create a ghost
        # node or edge.
        self.post("/api/file", {"path": "ghost.md",
            "content": "# Ghost\n\n[[nonexistent]] and [missing](nope.md).\n"})
        data = self._graph()
        ids = {n["id"] for n in data["nodes"]}
        self.assertNotIn("nonexistent", ids)
        self.assertNotIn("nope.md", ids)

    def test_anchor_fragment_stripped(self):
        # [[Welcome#section]] should link to Welcome.md, not a ghost node.
        self.post("/api/file", {"path": "anchor.md",
            "content": "# Anchor\n\n[[Welcome#intro]] link.\n"})
        data = self._graph()
        pairs = {(e["source"], e["target"]) for e in data["edges"]}
        self.assertIn(("Welcome.md", "anchor.md"), pairs)


class TestTodoScan(unittest.TestCase):
    """The shared todo-marker scanner (docs/architecture/todo-markers.md §1)."""

    def test_shared_fixture_cases(self):
        fixture = os.path.join(ROOT, "tests", "fixtures", "todo_markers.json")
        with open(fixture, "r", encoding="utf-8") as f:
            cases = json.load(f)
        self.assertTrue(cases)
        for case in cases:
            with self.subTest(case=case["name"]):
                self.assertEqual(
                    nb._scan_todo_markers(case["markdown"]), case["items"])

    def test_crlf_matches_lf(self):
        lf = "text {{TODO: a}}\nmore {{DONE: b}}\n"
        expected = [
            {"line": 1, "col": 6, "state": "todo", "text": "a",
             "occurrence": 0},
            {"line": 2, "col": 6, "state": "done", "text": "b",
             "occurrence": 0},
        ]
        self.assertEqual(nb._scan_todo_markers(lf), expected)
        self.assertEqual(
            nb._scan_todo_markers(lf.replace("\n", "\r\n")), expected)

    def test_lone_cr_terminators(self):
        self.assertEqual(
            nb._scan_todo_markers(
                "{{TODO: a}}\r{{DONE: b}}\r"),
            [
                {"line": 1, "col": 1, "state": "todo", "text": "a",
                 "occurrence": 0},
                {"line": 2, "col": 1, "state": "done", "text": "b",
                 "occurrence": 0},
            ])

    def test_missing_final_newline(self):
        text = "text\n{{TODO: a}}"
        self.assertEqual(
            nb._scan_todo_markers(text),
            [{"line": 2, "col": 1, "state": "todo", "text": "a",
              "occurrence": 0}])

    def test_u2028_does_not_shift_line_numbers(self):
        text = "line one\u2028still one\n{{TODO: a}}"
        self.assertEqual(
            nb._scan_todo_markers(text),
            [{"line": 2, "col": 1, "state": "todo", "text": "a",
              "occurrence": 0}])

    def test_col_is_code_point_column(self):
        self.assertEqual(
            nb._scan_todo_markers("😀 {{TODO: a}}"),
            [{"line": 1, "col": 3, "state": "todo", "text": "a",
              "occurrence": 0}])

    def test_case_insensitive_states(self):
        text = "{{todo: a}}\n{{DoNe: b}}"
        self.assertEqual(
            nb._scan_todo_markers(text),
            [
                {"line": 1, "col": 1, "state": "todo", "text": "a",
                 "occurrence": 0},
                {"line": 2, "col": 1, "state": "done", "text": "b",
                 "occurrence": 0},
            ])

    def test_occurrence_counts_across_states(self):
        text = "{{TODO: same}}\n{{DONE: same}}\n{{TODO: same}}"
        self.assertEqual(
            nb._scan_todo_markers(text),
            [
                {"line": 1, "col": 1, "state": "todo", "text": "same",
                 "occurrence": 0},
                {"line": 2, "col": 1, "state": "done", "text": "same",
                 "occurrence": 1},
                {"line": 3, "col": 1, "state": "todo", "text": "same",
                 "occurrence": 2},
            ])

    def test_only_listed_escapes_unescape(self):
        self.assertEqual(
            nb._scan_todo_markers("{{TODO: a\\}b\\\\c\\|d\\ne}}"),
            [{"line": 1, "col": 1, "state": "todo",
              "text": "a}b\\c|d\\ne", "occurrence": 0}])


class TestTodosApi(BaseTest):
    """GET /api/todos and POST /api/todos/state (todo-markers.md §2, §3)."""

    ADMIN_PW = "admin-pw"
    VIEWER_PW = "viewer-pw"

    def setUp(self):
        super().setUp()
        nb._login_failures.clear()
        shutil.rmtree(nb.DATA_DIR)
        os.makedirs(nb.DATA_DIR)

    # --- helpers --------------------------------------------------------
    def _write(self, rel, content):
        full = os.path.join(nb.DATA_DIR, rel)
        os.makedirs(os.path.dirname(full), exist_ok=True)
        if isinstance(content, bytes):
            with open(full, "wb") as f:
                f.write(content)
        else:
            with open(full, "w", encoding="utf-8", newline="") as f:
                f.write(content)
        return full

    def _enable_auth(self):
        import bcrypt as _bcrypt
        with open(nb.AUTH_FILE, "w", encoding="utf-8") as f:
            json.dump({
                "secret": "test-secret",
                "admin_password_hash": _bcrypt.hashpw(
                    self.ADMIN_PW.encode("utf-8"),
                    _bcrypt.gensalt(4)).decode(),
                "viewer_password_hash": _bcrypt.hashpw(
                    self.VIEWER_PW.encode("utf-8"),
                    _bcrypt.gensalt(4)).decode(),
            }, f)

    def _login_session(self, password):
        client = nb.app.test_client()
        r = client.post("/api/login", json={"password": password})
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        return client

    def _todos(self, client=None):
        r = (client or self.client).get("/api/todos")
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        return r.get_json()

    def _state_body(self, **overrides):
        body = {"path": "a.md", "line": 1, "col": 1, "text": "fix",
                "expectState": "todo", "state": "done"}
        body.update(overrides)
        return body

    # --- GET /api/todos -------------------------------------------------
    def test_get_auth_roles_and_no_store(self):
        self._write("a.md", "a {{TODO: fix}}\n")
        r = self.client.get("/api/todos")
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.headers.get("Cache-Control"), "no-store, private")
        self._enable_auth()
        anon = self.client.get("/api/todos")
        self.assertEqual(anon.status_code, 401)
        self.assertEqual(anon.headers.get("Cache-Control"), "no-store, private")
        for pw in (self.ADMIN_PW, self.VIEWER_PW):
            client = self._login_session(pw)
            r = client.get("/api/todos")
            self.assertEqual(r.status_code, 200, pw)
            self.assertEqual(r.headers.get("Cache-Control"), "no-store, private")
            self.assertEqual(r.get_json()["items"], [{
                "file": "a.md", "line": 1, "col": 3, "state": "todo",
                "text": "fix", "occurrence": 0,
            }])

    def test_get_unknown_workspace_is_404(self):
        r = self.client.get("/api/todos",
                            headers={nb.WORKSPACE_HEADER: "ghost"})
        self.assertEqual(r.status_code, 404)
        self.assertEqual(r.get_json()["code"], "unknown_workspace")
        self.assertEqual(r.headers.get("Cache-Control"), "no-store, private")

    def test_get_excludes_hidden_and_non_markdown(self):
        self._write("visible.md", "{{TODO: visible}}\n")
        self._write("notes.txt", "{{TODO: text}}\n")
        self._write(".hidden.md", "{{TODO: hidden file}}\n")
        self._write(".hiddendir/a.md", "{{TODO: hidden dir}}\n")
        self._write("sub/.hidden/b.md", "{{TODO: hidden nested}}\n")
        data = self._todos()
        self.assertEqual(
            [(i["file"], i["text"]) for i in data["items"]],
            [("visible.md", "visible")])

    def test_get_skips_invalid_utf8_and_unreadable(self):
        self._write("good.md", "{{TODO: good}}\n")
        self._write("bad.md", b"{{TODO: bad}}\n\xff\n")
        self._write("unreadable.md", "{{TODO: unreadable}}\n")
        orig_open = open

        def fake_open(path, *args, **kwargs):
            if os.path.basename(str(path)) == "unreadable.md":
                raise OSError("denied")
            return orig_open(path, *args, **kwargs)

        with mock.patch("builtins.open", side_effect=fake_open):
            data = self._todos()
        self.assertEqual(
            [(i["file"], i["text"]) for i in data["items"]],
            [("good.md", "good")])

    def test_get_sorts_by_file_then_line_then_col(self):
        self._write("b.md", "{{TODO: b1}}\n")
        self._write("a.md",
                    "text\n{{TODO: a1}}\n\n{{TODO: a2}} {{TODO: a3}}\n")
        data = self._todos()
        self.assertFalse(data["timedOut"])
        self.assertEqual(
            [(i["file"], i["line"], i["col"], i["text"])
             for i in data["items"]],
            [("a.md", 2, 1, "a1"), ("a.md", 4, 1, "a2"),
             ("a.md", 4, 14, "a3"), ("b.md", 1, 1, "b1")])

    def test_get_timed_out_with_zero_budget(self):
        self._write("a.md", "{{TODO: fix}}\n")
        with mock.patch.object(nb, "SCAN_TIMEOUT_SECONDS", 0):
            r = self.client.get("/api/todos")
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.get_json(), {"items": [], "timedOut": True})

    def test_get_occurrences_across_states(self):
        self._write("a.md",
                    "{{TODO: same}}\n{{DONE: same}}\n{{TODO: same}}\n")
        data = self._todos()
        self.assertEqual(
            [(i["line"], i["col"], i["state"], i["occurrence"])
             for i in data["items"]],
            [(1, 1, "todo", 0), (2, 1, "done", 1), (3, 1, "todo", 2)])

    def test_get_item_shape(self):
        self._write("a.md", "{{DONE: fix}}\n")
        item = self._todos()["items"][0]
        self.assertEqual(set(item), {"file", "line", "col", "state", "text",
                                     "occurrence"})

    # --- POST /api/todos/state validation -------------------------------
    def test_post_viewer_is_403(self):
        self._write("a.md", "{{TODO: fix}}\n")
        self._enable_auth()
        client = self._login_session(self.VIEWER_PW)
        r = client.post("/api/todos/state", json=self._state_body())
        self.assertEqual(r.status_code, 403)
        self.assertEqual(self._write_bytes("a.md"), b"{{TODO: fix}}\n")

    def _write_bytes(self, rel):
        with open(os.path.join(nb.DATA_DIR, rel), "rb") as f:
            return f.read()

    def test_post_field_validation_is_400(self):
        self._write("a.md", "{{TODO: fix}}\n")
        before = self._write_bytes("a.md")
        cases = [
            {},
            {k: v for k, v in self._state_body().items() if k != "text"},
            {k: v for k, v in self._state_body().items() if k != "col"},
            self._state_body(path=123),
            self._state_body(line=0),
            self._state_body(line=-1),
            self._state_body(line="1"),
            self._state_body(line=True),
            self._state_body(line=1.5),
            self._state_body(col=0),
            self._state_body(col=-1),
            self._state_body(col="1"),
            self._state_body(col=True),
            self._state_body(col=1.5),
            self._state_body(text=None),
            self._state_body(expectState="open"),
            self._state_body(state="open"),
            self._state_body(expectState="todo", state="todo"),
            self._state_body(expectState="done", state="done"),
        ]
        for body in cases:
            with self.subTest(body=body):
                r = self.client.post("/api/todos/state", json=body)
                self.assertEqual(r.status_code, 400)
        self.assertEqual(self._write_bytes("a.md"), before)

    def test_post_invalid_paths_are_400(self):
        self._write("a.md", "{{TODO: fix}}\n")
        for path in ("/etc/passwd.md", "../x.md", "a/../b.md", "./b.md",
                     ".hidden/../b.md", " .hidden.md",
                     ".hidden.md", "sub/.hidden/a.md", "a.txt", ".md"):
            with self.subTest(path=path):
                r = self.client.post("/api/todos/state",
                                     json=self._state_body(path=path))
                self.assertEqual(r.status_code, 400)
                self.assertEqual(r.get_json()["error"], "Invalid path")

    def test_post_missing_file_is_404(self):
        r = self.client.post("/api/todos/state",
                             json=self._state_body(path="missing.md"))
        self.assertEqual(r.status_code, 404)
        self.assertEqual(r.get_json()["error"], "File not found")
        os.makedirs(os.path.join(nb.DATA_DIR, "folder.md"))
        r = self.client.post("/api/todos/state",
                             json=self._state_body(path="folder.md"))
        self.assertEqual(r.status_code, 404)

    def test_post_non_utf8_file_is_400(self):
        self._write("a.md", b"{{TODO: fix}}\n\xff\n")
        before = self._write_bytes("a.md")
        r = self.client.post("/api/todos/state", json=self._state_body())
        self.assertEqual(r.status_code, 400)
        self.assertEqual(r.get_json()["error"],
                         "Note is not valid UTF-8")
        self.assertEqual(self._write_bytes("a.md"), before)

    def test_post_stale_is_409_and_file_unchanged(self):
        self._write("a.md", "{{TODO: fix}}\n")
        before = self._write_bytes("a.md")
        for body in (self._state_body(line=2),
                     self._state_body(col=2),
                     self._state_body(col=99),
                     self._state_body(text="other"),
                     self._state_body(expectState="done", state="todo")):
            with self.subTest(body=body):
                r = self.client.post("/api/todos/state", json=body)
                self.assertEqual(r.status_code, 409)
                data = r.get_json()
                self.assertEqual(data["code"], "stale")
                self.assertEqual(data["error"],
                                 "This todo changed or moved. Refresh the list.")
                self.assertEqual(self._write_bytes("a.md"), before)

    # --- POST /api/todos/state behavior ---------------------------------
    def test_post_happy_both_directions_and_response_shape(self):
        original = "before {{TODO: fix}} middle {{DONE: other}}\nafter"
        self._write("a.md", original)
        updated = "before {{DONE: fix}} middle {{DONE: other}}\nafter"
        r = self.client.post("/api/todos/state",
                             json=self._state_body(line=1, col=8))
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        body = r.get_json()
        self.assertEqual(set(body), {"path", "item", "content", "size",
                                     "mtime"})
        self.assertEqual(body["path"], "a.md")
        self.assertEqual(body["item"], {
            "file": "a.md", "line": 1, "col": 8, "state": "done",
            "text": "fix", "occurrence": 0,
        })
        self.assertEqual(body["content"], updated)
        self.assertEqual(body["size"], len(updated))
        self.assertIsInstance(body["mtime"], float)
        self.assertEqual(body["mtime"],
                         os.stat(os.path.join(nb.DATA_DIR, "a.md")).st_mtime)
        self.assertEqual(self._write_bytes("a.md"), updated.encode("utf-8"))
        # Toggle back done -> todo.
        r = self.client.post("/api/todos/state", json=self._state_body(
            line=1, col=8, expectState="done", state="todo"))
        self.assertEqual(r.status_code, 200)
        body = r.get_json()
        self.assertEqual(body["item"]["state"], "todo")
        self.assertEqual(body["content"], original)
        self.assertEqual(self._write_bytes("a.md"), original.encode("utf-8"))
        # Other markers are untouched.
        self.assertIn("{{DONE: other}}", body["content"])

    def test_post_rewrites_only_the_target_marker(self):
        self._write("a.md", "one {{TODO: a}} two {{TODO: b}}\n")
        r = self.client.post("/api/todos/state", json=self._state_body(
            line=1, col=21, text="b"))
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        self.assertEqual(
            self._write_bytes("a.md"),
            b"one {{TODO: a}} two {{DONE: b}}\n")
        self.assertEqual(r.get_json()["item"]["col"], 21)

    def test_post_writes_canonical_keyword_and_leaves_other_lowercase(self):
        self._write("a.md", "{{todo: fix}}\n{{todo: keep}}\n")
        r = self.client.post("/api/todos/state", json=self._state_body())
        self.assertEqual(r.status_code, 200)
        self.assertEqual(self._write_bytes("a.md"),
                         b"{{DONE: fix}}\n{{todo: keep}}\n")
        self.assertEqual(r.get_json()["item"]["text"], "fix")
        self.assertEqual(r.get_json()["item"]["state"], "done")

    def test_post_preserves_crlf_on_disk_and_returns_lf_content(self):
        self._write("a.md",
                    b"title\r\n\r\nA {{TODO: fix}} end\r\n")
        r = self.client.post("/api/todos/state",
                             json=self._state_body(line=3, col=3))
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        body = r.get_json()
        expected_lf = "title\n\nA {{DONE: fix}} end\n"
        self.assertEqual(body["content"], expected_lf)
        self.assertEqual(body["size"], len(expected_lf))
        self.assertEqual(self._write_bytes("a.md"),
                         b"title\r\n\r\nA {{DONE: fix}} end\r\n")
        r_get = self.client.get("/api/file?path=a.md")
        self.assertEqual(r_get.status_code, 200)
        self.assertEqual(r_get.get_json()["content"], body["content"])

    def test_post_preserves_lone_cr_line_endings(self):
        self._write("a.md", b"title\r\rA {{TODO: fix}} end\r")
        r = self.client.post("/api/todos/state",
                             json=self._state_body(line=3, col=3))
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        self.assertEqual(self._write_bytes("a.md"),
                         b"title\r\rA {{DONE: fix}} end\r")
        self.assertEqual(r.get_json()["content"],
                         "title\n\nA {{DONE: fix}} end\n")

    def test_post_preserves_missing_final_newline(self):
        self._write("a.md", b"A {{TODO: fix}}")
        r = self.client.post("/api/todos/state",
                             json=self._state_body(col=3))
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        self.assertEqual(self._write_bytes("a.md"), b"A {{DONE: fix}}")
        body = r.get_json()
        self.assertEqual(body["content"], "A {{DONE: fix}}")
        self.assertEqual(body["size"], len("A {{DONE: fix}}"))

    def test_post_returns_current_occurrence(self):
        self._write("a.md",
                    "{{TODO: same}}\n{{TODO: same}}\n{{TODO: same}}\n")
        r = self.client.post("/api/todos/state", json=self._state_body(
            line=2, text="same"))
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        item = r.get_json()["item"]
        self.assertEqual(item["line"], 2)
        self.assertEqual(item["col"], 1)
        self.assertEqual(item["state"], "done")
        self.assertEqual(item["occurrence"], 1)
        data = self._todos()
        self.assertEqual(
            [(i["line"], i["state"], i["occurrence"]) for i in data["items"]],
            [(1, "todo", 0), (2, "done", 1), (3, "todo", 2)])

    # --- lock -----------------------------------------------------------
    def test_held_write_lock_blocks_todo_toggle(self):
        self._write("a.md", "{{TODO: fix}}\n")
        acquired = threading.Event()
        release = threading.Event()
        result = queue.Queue()

        def holder():
            with nb._note_write_lock:
                acquired.set()
                release.wait(5)

        def toggler():
            client = nb.app.test_client()
            r = client.post("/api/todos/state", json=self._state_body())
            result.put((r.status_code, r.get_json()))

        holder_thread = threading.Thread(target=holder)
        holder_thread.start()
        self.assertTrue(acquired.wait(2))
        worker = threading.Thread(target=toggler)
        worker.start()
        try:
            time.sleep(0.2)
            self.assertTrue(result.empty(),
                            "toggle completed while _note_write_lock was held")
        finally:
            release.set()
            holder_thread.join(2)
            worker.join(2)
        status, body = result.get_nowait()
        self.assertEqual(status, 200, body)
        self.assertEqual(body["item"]["state"], "done")
        self.assertEqual(self._write_bytes("a.md"), b"{{DONE: fix}}\n")

    def test_delete_contends_with_toggle_after_the_write(self):
        self._write("a.md", "{{TODO: fix}}\n")
        entered = threading.Event()
        release = threading.Event()
        first = {"call": True}
        orig_scan = nb._scan_todo_markers

        def slow_scan(text):
            items = orig_scan(text)
            if first["call"]:
                first["call"] = False
                entered.set()
                release.wait(5)
            return items

        toggle_result = queue.Queue()
        delete_result = queue.Queue()

        def toggler():
            client = nb.app.test_client()
            r = client.post("/api/todos/state", json=self._state_body())
            toggle_result.put(r.status_code)

        def deleter():
            client = nb.app.test_client()
            r = client.post("/api/delete", json={"path": "a.md"})
            delete_result.put(r.status_code)

        with mock.patch.object(nb, "_scan_todo_markers", side_effect=slow_scan):
            worker = threading.Thread(target=toggler)
            worker.start()
            self.assertTrue(entered.wait(2))
            deleter_thread = threading.Thread(target=deleter)
            deleter_thread.start()
            try:
                time.sleep(0.2)
                self.assertTrue(
                    delete_result.empty(),
                    "delete completed while the todo toggle held the lock")
            finally:
                release.set()
                worker.join(2)
                deleter_thread.join(2)
        self.assertEqual(toggle_result.get_nowait(), 200)
        self.assertEqual(delete_result.get_nowait(), 200)
        self.assertFalse(os.path.exists(os.path.join(nb.DATA_DIR, "a.md")))


class TestConfig(BaseTest):
    def test_default_empty(self):
        code, data = self.jget("/api/config")
        self.assertEqual(code, 200)
        # An empty prefs file still answers with the two state keys, so the
        # response shape never depends on what is stored.
        self.assertEqual(data, {"workspaceState": {},
                                "workspaceStateRev": {}})

    def test_roundtrip(self):
        r = self.post("/api/config", {"theme": "light", "lastFile": "a.md",
                                      "sidebarCollapsed": True})
        self.assertEqual(r.status_code, 200)
        code, data = self.jget("/api/config")
        self.assertEqual(code, 200)
        self.assertEqual(data["theme"], "light")
        self.assertTrue(data["sidebarCollapsed"])

    def test_rejects_non_object(self):
        r = self.client.post("/api/config", json=["not", "an", "object"])
        # json= with a list still sends a JSON array; server checks for dict
        self.assertEqual(r.status_code, 400)


class TestInfo(BaseTest):
    def test_returns_dirs(self):
        code, data = self.jget("/api/info")
        self.assertEqual(code, 200)
        self.assertEqual(data["data_dir"], nb.DATA_DIR)
        self.assertEqual(data["config_dir"], nb.CONFIG_DIR)
        # Sanity: these are absolute paths under the temp dir.
        self.assertTrue(os.path.isabs(data["data_dir"]))


class TestAuth(BaseTest):
    """Two-password auth: admin (r/w) + viewer (r/o).

    Each test starts with a freshly-seeded config dir (BaseTest.setUp wipes
    it), then writes a custom auth.json with bcrypt-hashed admin + viewer
    passwords. The rate limiter is reset between tests so failures in one
    test don't bleed into the next.
    """

    ADMIN_PW = "admin-pw-secret"
    VIEWER_PW = "viewer-pw-secret"

    def setUp(self):
        super().setUp()
        # Reset the in-memory rate limiter so a test that intentionally trips
        # 5 failures doesn't lock out the next test's IP.
        nb._login_failures.clear()
        # BaseTest.setUp already wiped CONFIG_DIR; write our own auth.json
        # with both roles configured.
        import bcrypt as _bcrypt
        self._auth = {
            "secret": "test-secret-not-used-for-signing-just-a-stand-in",
            "admin_password_hash": _bcrypt.hashpw(
                self.ADMIN_PW.encode("utf-8"), _bcrypt.gensalt(12)
            ).decode(),
            "viewer_password_hash": _bcrypt.hashpw(
                self.VIEWER_PW.encode("utf-8"), _bcrypt.gensalt(12)
            ).decode(),
        }
        with open(nb.AUTH_FILE, "w", encoding="utf-8") as f:
            json.dump(self._auth, f)

    def _login(self, password):
        return self.client.post("/api/login", json={"password": password})

    def _login_session(self, password):
        """Log in and return a fresh test client with the session cookie set."""
        client = nb.app.test_client()
        r = client.post("/api/login", json={"password": password})
        self.assertEqual(r.status_code, 200, "login failed: %s" % r.get_data(as_text=True))
        return client

    # --- status / no-auth bypass -----------------------------------------
    def test_status_reports_enabled_when_passwords_set(self):
        code, data = self.jget("/api/auth")
        self.assertEqual(code, 200)
        self.assertTrue(data["enabled"])
        self.assertIsNone(data["role"])

    def test_status_reports_role_when_logged_in(self):
        client = self._login_session(self.ADMIN_PW)
        r = client.get("/api/auth")
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.get_json()["role"], "admin")

    def test_no_auth_file_disables_layer(self):
        # Fresh client + no auth.json on disk -> enabled is False.
        if os.path.isfile(nb.AUTH_FILE):
            os.remove(nb.AUTH_FILE)
        client = nb.app.test_client()
        # Reads work without any session.
        r = client.get("/api/auth")
        self.assertEqual(r.status_code, 200)
        self.assertFalse(r.get_json()["enabled"])
        # Writes work without any session.
        r = client.post("/api/file", json={"path": "x.md", "content": "y"})
        self.assertEqual(r.status_code, 200)

    # --- gating ----------------------------------------------------------
    def test_read_requires_login(self):
        r = self.client.get("/api/file?path=Welcome.md")
        self.assertEqual(r.status_code, 401)

    def test_viewer_can_read(self):
        client = self._login_session(self.VIEWER_PW)
        r = client.get("/api/file?path=Welcome.md")
        self.assertEqual(r.status_code, 200)
        self.assertIn("Welcome", r.get_json()["content"])

    def test_admin_can_read(self):
        client = self._login_session(self.ADMIN_PW)
        r = client.get("/api/file?path=Welcome.md")
        self.assertEqual(r.status_code, 200)

    def test_viewer_cannot_write(self):
        client = self._login_session(self.VIEWER_PW)
        r = client.post("/api/file", json={"path": "x.md", "content": "y"})
        self.assertEqual(r.status_code, 403)

    def test_admin_can_write(self):
        client = self._login_session(self.ADMIN_PW)
        r = client.post("/api/file", json={"path": "x.md", "content": "y"})
        self.assertEqual(r.status_code, 200)
        # Round-trip
        r = client.get("/api/file?path=x.md")
        self.assertEqual(r.get_json()["content"], "y")

    def test_viewer_cannot_use_any_mutating_route(self):
        client = self._login_session(self.VIEWER_PW)
        for path, body in [
            ("/api/file",   {"path": "x.md", "content": "y"}),
            ("/api/file/append", {"path": "x.md", "content": "y"}),
            ("/api/edit",   {"path": "x.md", "edits": [{"op": "append", "text": "y"}]}),
            ("/api/create", {"path": "x", "type": "dir"}),
            ("/api/move",   {"from": "Welcome.md", "to": "x.md"}),
            ("/api/copy",   {"from": "Welcome.md", "to": "x.md"}),
            ("/api/delete", {"path": "Welcome.md"}),
            ("/api/todos/state", {"path": "Welcome.md", "line": 1,
                                   "text": "x", "expectState": "todo",
                                   "state": "done"}),
            ("/api/config", {"theme": "dark"}),
        ]:
            r = client.post(path, json=body)
            self.assertEqual(
                r.status_code, 403,
                "viewer should be 403 on %s, got %s: %s"
                % (path, r.status_code, r.get_data(as_text=True)),
            )

    def test_admin_can_use_all_mutating_routes(self):
        client = self._login_session(self.ADMIN_PW)
        # create
        r = client.post("/api/create", json={"path": "sub", "type": "dir"})
        self.assertEqual(r.status_code, 200)
        # save
        r = client.post("/api/file", json={"path": "sub/a.md", "content": "A"})
        self.assertEqual(r.status_code, 200)
        # move
        r = client.post("/api/move", json={"from": "sub/a.md", "to": "sub/b.md"})
        self.assertEqual(r.status_code, 200)
        # copy
        r = client.post("/api/copy", json={"from": "sub/b.md", "to": "sub/c.md"})
        self.assertEqual(r.status_code, 200)
        # delete
        r = client.post("/api/delete", json={"path": "sub/c.md"})
        self.assertEqual(r.status_code, 200)
        # todo state
        r = client.post("/api/file", json={"path": "sub/todo.md",
                                           "content": "{{TODO: x}}\n"})
        self.assertEqual(r.status_code, 200)
        r = client.post("/api/todos/state", json={
            "path": "sub/todo.md", "line": 1, "col": 1, "text": "x",
            "expectState": "todo", "state": "done"})
        self.assertEqual(r.status_code, 200)
        # config
        r = client.post("/api/config", json={"theme": "light"})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.get_json()["ok"], True)

    def test_index_unauthenticated(self):
        # GET / must always work so the login UI can load.
        r = self.client.get("/")
        self.assertEqual(r.status_code, 200)

    # --- login / logout --------------------------------------------------
    def test_login_with_admin_password(self):
        r = self._login(self.ADMIN_PW)
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.get_json()["role"], "admin")

    def test_login_with_viewer_password(self):
        r = self._login(self.VIEWER_PW)
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.get_json()["role"], "viewer")

    def test_admin_takes_precedence_when_password_matches_both(self):
        # Make the admin hash equal the viewer hash so the same password
        # works for both; the server should still resolve to admin.
        import bcrypt as _bcrypt
        shared = _bcrypt.hashpw(b"shared", _bcrypt.gensalt(12)).decode()
        self._auth["admin_password_hash"] = shared
        self._auth["viewer_password_hash"] = shared
        with open(nb.AUTH_FILE, "w", encoding="utf-8") as f:
            json.dump(self._auth, f)
        r = self._login("shared")
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.get_json()["role"], "admin")

    def test_login_with_wrong_password(self):
        r = self._login("nope")
        self.assertEqual(r.status_code, 401)

    def test_login_rejects_empty_password(self):
        r = self._login("")
        self.assertEqual(r.status_code, 400)

    def test_logout_clears_session(self):
        client = self._login_session(self.ADMIN_PW)
        r = client.post("/api/logout")
        self.assertEqual(r.status_code, 200)
        # Subsequent gated call is 401 again.
        r = client.get("/api/file?path=Welcome.md")
        self.assertEqual(r.status_code, 401)

    def test_logout_requires_login_when_auth_enabled(self):
        r = self.client.post("/api/logout")
        self.assertEqual(r.status_code, 401)

    # --- rate limiter ----------------------------------------------------
    def test_rate_limiter_locks_out_after_5_failures(self):
        for _ in range(nb._LOGIN_FAIL_LIMIT):
            r = self._login("wrong-pw")
            self.assertEqual(
                r.status_code, 401,
                "expected 401, got %s" % r.status_code,
            )
        # The next attempt, even with the right password, is 429.
        r = self._login(self.ADMIN_PW)
        self.assertEqual(r.status_code, 429)

    def test_rate_limiter_resets_on_success(self):
        # Trip 4 failures (under the limit), then log in successfully.
        for _ in range(nb._LOGIN_FAIL_LIMIT - 1):
            self._login("wrong-pw")
        r = self._login(self.ADMIN_PW)
        self.assertEqual(r.status_code, 200)
        # Subsequent failures are counted from scratch.
        for _ in range(nb._LOGIN_FAIL_LIMIT - 1):
            r = self._login("wrong-pw")
            self.assertEqual(r.status_code, 401)


class TestAuthNoViewer(BaseTest):
    """Admin password set, viewer password NOT set: auth layer is on,
    so both reads and writes require a session. The viewer password
    is now a secondary login option, not a read-gating switch: as
    soon as the admin password exists, the server must not hand any
    notebook data to a client that hasn't logged in. Earlier this
    class asserted that reads were open in the admin-only mode; the
    CSS blur in front of the render was cosmetic, the data was
    already on the wire. See the read_login_required docstring in
    app.py for the policy."""

    ADMIN_PW = "admin-only-pw"

    def setUp(self):
        super().setUp()
        nb._login_failures.clear()
        import bcrypt as _bcrypt
        self._auth = {
            "secret": "test-secret",
            "admin_password_hash": _bcrypt.hashpw(
                self.ADMIN_PW.encode("utf-8"), _bcrypt.gensalt(12)
            ).decode(),
        }
        with open(nb.AUTH_FILE, "w", encoding="utf-8") as f:
            json.dump(self._auth, f)

    def test_status_shape(self):
        code, data = self.jget("/api/auth")
        self.assertEqual(code, 200)
        self.assertTrue(data["enabled"])
        self.assertTrue(data["hasAdmin"])
        self.assertFalse(data["hasViewer"])
        self.assertIsNone(data["role"])

    def test_reads_require_session(self):
        # Admin set, no viewer -> reads are still 401 without a session.
        # The admin-only mode used to leave reads open (with only a
        # cosmetic blur on the rendered content), which leaked the full
        # file tree + bodies + search hits to any visitor. That's gone.
        for path in [
            "/api/tree",
            "/api/file?path=Welcome.md",
            "/api/search?q=Welcome",
            "/api/config",
            "/api/info",
        ]:
            r = self.client.get(path)
            self.assertEqual(
                r.status_code, 401,
                "expected 401 on %s, got %s" % (path, r.status_code),
            )
            body = r.get_data(as_text=True)
            # The 401 body is just an error message; it must not contain
            # any note content the server is protecting.
            self.assertNotIn("Welcome content", body,
                "%s 401 leaked file content: %r" % (path, body[:200]))
            self.assertNotIn("## One", body,
                "%s 401 leaked note content: %r" % (path, body[:200]))

    def test_admin_can_read_after_login(self):
        # Logging in (with the admin password) unlocks the reads.
        client = self._login_session(self.ADMIN_PW)
        r = client.get("/api/file?path=Welcome.md")
        self.assertEqual(r.status_code, 200)
        self.assertIn("Welcome", r.get_json()["content"])
        r = client.get("/api/tree")
        self.assertEqual(r.status_code, 200)
        r = client.get("/api/config")
        self.assertEqual(r.status_code, 200)
        r = client.get("/api/info")
        self.assertEqual(r.status_code, 200)

    def test_writes_still_require_admin(self):
        r = self.client.post("/api/file", json={"path": "x.md", "content": "y"})
        self.assertEqual(r.status_code, 401)

        viewer_client = nb.app.test_client()   # no session at all
        r = viewer_client.post("/api/file", json={"path": "x.md", "content": "y"})
        self.assertEqual(r.status_code, 401)

        admin_client = nb.app.test_client()
        r = admin_client.post("/api/login", json={"password": self.ADMIN_PW})
        self.assertEqual(r.status_code, 200)
        r = admin_client.post("/api/file", json={"path": "x.md", "content": "y"})
        self.assertEqual(r.status_code, 200)

    def test_login_with_nonexistent_viewer_password(self):
        # No viewer password on disk; any attempt with a non-admin password
        # is just a 401 (we don't reveal that the role is missing).
        r = self.client.post("/api/login", json={"password": "anything"})
        self.assertEqual(r.status_code, 401)

    # Used by this class. Not in BaseTest.
    def _login_session(self, password):
        client = nb.app.test_client()
        r = client.post("/api/login", json={"password": password})
        self.assertEqual(r.status_code, 200, "login failed: %s" % r.get_data(as_text=True))
        return client


class TestAuthSetPasswords(BaseTest):
    """/api/auth/passwords: admin sets or changes admin/viewer passwords.

    Starts with NO auth configured. Each test logs in as admin (after
    setting one), then exercises the passwords route. The rate limiter
    is reset between tests.
    """

    ADMIN_PW = "admin-pw-secret"
    VIEWER_PW = "viewer-pw-secret"
    NEW_ADMIN_PW = "new-admin-pw-secret"
    NEW_VIEWER_PW = "new-viewer-pw-secret"

    def setUp(self):
        super().setUp()
        nb._login_failures.clear()
        # Start with NO auth on disk; we'll set the admin password via
        # the route once a test is ready to exercise it.
        # (BaseTest.setUp already wiped CONFIG_DIR.)

    def _set_initial_admin(self):
        """Write a barebones auth.json (admin only) directly so we can
        log in. Real flows go through the route under test."""
        import bcrypt as _bcrypt
        data = {
            "secret": "test-secret",
            "admin_password_hash": _bcrypt.hashpw(
                self.ADMIN_PW.encode("utf-8"), _bcrypt.gensalt(12)
            ).decode(),
        }
        with open(nb.AUTH_FILE, "w", encoding="utf-8") as f:
            json.dump(data, f)

    def _admin_client(self):
        client = nb.app.test_client()
        r = client.post("/api/login", json={"password": self.ADMIN_PW})
        self.assertEqual(r.status_code, 200, "login failed: %s" % r.get_data(as_text=True))
        return client

    def _set(self, client, body):
        return client.post("/api/auth/passwords", json=body)

    # --- gating ----------------------------------------------------------
    def test_requires_admin_role(self):
        # No admin password set yet -> the route is open (no auth at all).
        # We can't easily test "auth is on, viewer tries passwords" without
        # a way to create an admin session, so we test the negative case
        # separately. When auth is fully off, the route is also un-gated.
        r = self.client.post("/api/auth/passwords",
                             json={"admin_password": "abcdef", "viewer_password": None})
        self.assertEqual(r.status_code, 200,
            "when auth is fully off, passwords route is open; got %s"
            % r.get_data(as_text=True))

    def test_viewer_cannot_change_passwords(self):
        self._set_initial_admin()
        # Add a viewer hash so we can log in as viewer.
        import bcrypt as _bcrypt
        with open(nb.AUTH_FILE, "r", encoding="utf-8") as f:
            auth = json.load(f)
        auth["viewer_password_hash"] = _bcrypt.hashpw(
            self.VIEWER_PW.encode("utf-8"), _bcrypt.gensalt(12)
        ).decode()
        with open(nb.AUTH_FILE, "w", encoding="utf-8") as f:
            json.dump(auth, f)
        client = nb.app.test_client()
        r = client.post("/api/login", json={"password": self.VIEWER_PW})
        self.assertEqual(r.status_code, 200)
        r = client.post("/api/auth/passwords",
                        json={"admin_password": "hacked", "viewer_password": None})
        self.assertEqual(r.status_code, 403)

    def test_unauthenticated_cannot_change_passwords(self):
        self._set_initial_admin()
        r = self.client.post("/api/auth/passwords",
                             json={"admin_password": "hacked", "viewer_password": None})
        self.assertEqual(r.status_code, 401)

    # --- happy paths -----------------------------------------------------
    def test_admin_can_set_viewer_password(self):
        self._set_initial_admin()
        client = self._admin_client()
        r = self._set(client, {"admin_password": None, "viewer_password": self.NEW_VIEWER_PW})
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        body = r.get_json()
        self.assertTrue(body["ok"])
        self.assertTrue(body["hasAdmin"])
        self.assertTrue(body["hasViewer"])
        # Log in as the new viewer to confirm it sticks.
        new_client = nb.app.test_client()
        r = new_client.post("/api/login", json={"password": self.NEW_VIEWER_PW})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.get_json()["role"], "viewer")

    def test_admin_can_change_admin_password(self):
        self._set_initial_admin()
        client = self._admin_client()
        # Changing the admin password requires the current one
        # (guards against an unattended / shared-machine admin
        # session silently rotating the password).
        r = self._set(client, {"admin_password": self.NEW_ADMIN_PW,
                               "admin_current_password": self.ADMIN_PW,
                               "viewer_password": None})
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        # Old password no longer works.
        old_client = nb.app.test_client()
        r = old_client.post("/api/login", json={"password": self.ADMIN_PW})
        self.assertEqual(r.status_code, 401)
        # New password works.
        new_client = nb.app.test_client()
        r = new_client.post("/api/login", json={"password": self.NEW_ADMIN_PW})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.get_json()["role"], "admin")

    def test_change_admin_password_requires_current(self):
        # Changing the admin password requires admin_current_password and
        # verifies it against the stored hash. A missing or wrong current
        # is rejected; the stored hash is unchanged.
        self._set_initial_admin()
        client = self._admin_client()
        # Missing current -> 400.
        r = self._set(client, {"admin_password": self.NEW_ADMIN_PW,
                               "viewer_password": None})
        self.assertEqual(r.status_code, 400)
        self.assertIn("Current admin password", r.get_json()["error"])
        # Wrong current -> 400.
        r = self._set(client, {"admin_password": self.NEW_ADMIN_PW,
                               "admin_current_password": "wrong-pw",
                               "viewer_password": None})
        self.assertEqual(r.status_code, 400)
        self.assertIn("Current admin password", r.get_json()["error"])
        # Confirm the original admin still works (no partial change).
        c = nb.app.test_client()
        r = c.post("/api/login", json={"password": self.ADMIN_PW})
        self.assertEqual(r.status_code, 200)
        # Correct current -> 200 and the new password takes effect.
        r = self._set(client, {"admin_password": self.NEW_ADMIN_PW,
                               "admin_current_password": self.ADMIN_PW,
                               "viewer_password": None})
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        new_client = nb.app.test_client()
        r = new_client.post("/api/login", json={"password": self.NEW_ADMIN_PW})
        self.assertEqual(r.status_code, 200)

    def test_admin_can_clear_viewer_password(self):
        self._set_initial_admin()
        # Add a viewer password first.
        import bcrypt as _bcrypt
        with open(nb.AUTH_FILE, "r", encoding="utf-8") as f:
            auth = json.load(f)
        auth["viewer_password_hash"] = _bcrypt.hashpw(
            self.VIEWER_PW.encode("utf-8"), _bcrypt.gensalt(12)
        ).decode()
        with open(nb.AUTH_FILE, "w", encoding="utf-8") as f:
            json.dump(auth, f)
        client = self._admin_client()
        r = self._set(client, {"admin_password": None, "viewer_password": ""})
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        self.assertFalse(r.get_json()["hasViewer"])
        # Reads are still gated: the admin password is what gates reads
        # now, not the viewer password. Clearing the viewer only means
        # the secondary login option is gone; admin logins still work
        # and reads without a session still 401.
        r = self.client.get("/api/file?path=Welcome.md")
        self.assertEqual(r.status_code, 401)
        # Admin can still log in and read.
        admin_client = nb.app.test_client()
        r = admin_client.post("/api/login", json={"password": self.ADMIN_PW})
        self.assertEqual(r.status_code, 200)
        r = admin_client.get("/api/file?path=Welcome.md")
        self.assertEqual(r.status_code, 200)

    def test_admin_pw_only_save_keeps_viewer_unchanged(self):
        self._set_initial_admin()
        import bcrypt as _bcrypt
        with open(nb.AUTH_FILE, "r", encoding="utf-8") as f:
            auth = json.load(f)
        auth["viewer_password_hash"] = _bcrypt.hashpw(
            self.VIEWER_PW.encode("utf-8"), _bcrypt.gensalt(12)
        ).decode()
        with open(nb.AUTH_FILE, "w", encoding="utf-8") as f:
            json.dump(auth, f)
        client = self._admin_client()
        # Save only the admin password (viewer_password: null = don't touch).
        # Current admin password is required to change it.
        r = self._set(client, {"admin_password": self.NEW_ADMIN_PW,
                               "admin_current_password": self.ADMIN_PW,
                               "viewer_password": None})
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        self.assertTrue(r.get_json()["hasViewer"])
        # Viewer still logs in with the old password.
        v = nb.app.test_client()
        r = v.post("/api/login", json={"password": self.VIEWER_PW})
        self.assertEqual(r.status_code, 200)

    # --- rejections ------------------------------------------------------
    def test_short_passwords_rejected(self):
        self._set_initial_admin()
        client = self._admin_client()
        # The length check runs after the current-password check on a
        # change, so we include admin_current_password to get past that
        # gate and reach the length validation.
        r = self._set(client, {"admin_password": "abc",
                               "admin_current_password": self.ADMIN_PW,
                               "viewer_password": None})
        self.assertEqual(r.status_code, 400)
        self.assertIn("Admin password", r.get_json()["error"])
        r = self._set(client, {"admin_password": None, "viewer_password": "abc"})
        self.assertEqual(r.status_code, 400)
        self.assertIn("Viewer password", r.get_json()["error"])

    def test_first_save_requires_admin_password(self):
        # No auth configured yet: a no-op save ({admin: null, viewer: null})
        # is technically valid (it just doesn't enable auth). The UI's
        # job is to require the field before allowing submit. We document
        # the permissive behavior here: the server does not refuse a
        # no-op when nothing's configured.
        r = self.client.post("/api/auth/passwords",
                             json={"admin_password": None, "viewer_password": None})
        self.assertEqual(r.status_code, 200)
        body = r.get_json()
        self.assertFalse(body["hasAdmin"])
        self.assertFalse(body["hasViewer"])

    def test_clear_admin_password_with_current(self):
        # Clearing the admin password (admin_password: "") is now allowed
        # when admin_current_password is provided and verified. This
        # disables the auth layer entirely.
        self._set_initial_admin()
        client = self._admin_client()
        r = self._set(client, {"admin_password": "",
                               "admin_current_password": self.ADMIN_PW,
                               "viewer_password": None})
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        body = r.get_json()
        self.assertFalse(body["hasAdmin"])
        # Auth is now disabled: reads and writes work without a session.
        anon = nb.app.test_client()
        r = anon.get("/api/auth")
        self.assertEqual(r.status_code, 200)
        self.assertFalse(r.get_json()["enabled"])
        r = anon.get("/api/file?path=Welcome.md")
        self.assertEqual(r.status_code, 200)
        r = anon.post("/api/file", json={"path": "x.md", "content": "y"})
        self.assertEqual(r.status_code, 200)

    def test_clear_admin_password_requires_current(self):
        # Clearing without admin_current_password is rejected.
        self._set_initial_admin()
        client = self._admin_client()
        r = self._set(client, {"admin_password": "", "viewer_password": None})
        self.assertEqual(r.status_code, 400)
        self.assertIn("Current admin password", r.get_json()["error"])
        # Admin can still log in (hash not changed).
        c = nb.app.test_client()
        r = c.post("/api/login", json={"password": self.ADMIN_PW})
        self.assertEqual(r.status_code, 200)

    def test_clear_admin_password_wrong_current(self):
        # Clearing with a wrong current password is rejected.
        self._set_initial_admin()
        client = self._admin_client()
        r = self._set(client, {"admin_password": "",
                               "admin_current_password": "wrong-pw",
                               "viewer_password": None})
        self.assertEqual(r.status_code, 400)
        self.assertIn("Current admin password", r.get_json()["error"])
        # Admin can still log in (hash not changed).
        c = nb.app.test_client()
        r = c.post("/api/login", json={"password": self.ADMIN_PW})
        self.assertEqual(r.status_code, 200)

    def test_clear_admin_also_clears_viewer(self):
        # Clearing the admin password also clears the viewer password,
        # since it is meaningless once auth is off.
        self._set_initial_admin()
        # Add a viewer password first.
        import bcrypt as _bcrypt
        with open(nb.AUTH_FILE, "r", encoding="utf-8") as f:
            auth = json.load(f)
        auth["viewer_password_hash"] = _bcrypt.hashpw(
            self.VIEWER_PW.encode("utf-8"), _bcrypt.gensalt(12)
        ).decode()
        with open(nb.AUTH_FILE, "w", encoding="utf-8") as f:
            json.dump(auth, f)
        client = self._admin_client()
        r = self._set(client, {"admin_password": "",
                               "admin_current_password": self.ADMIN_PW,
                               "viewer_password": None})
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        self.assertFalse(r.get_json()["hasAdmin"])
        self.assertFalse(r.get_json()["hasViewer"])
        # The viewer password no longer works (auth is disabled).
        v = nb.app.test_client()
        r = v.post("/api/login", json={"password": self.VIEWER_PW})
        self.assertEqual(r.status_code, 400)  # auth not enabled

    def test_clear_admin_when_no_admin_is_noop(self):
        # If no admin password is set, sending admin_password: "" is a
        # no-op (nothing to clear). The route is open when auth is off.
        r = self.client.post("/api/auth/passwords",
                             json={"admin_password": "", "viewer_password": None})
        self.assertEqual(r.status_code, 200)
        self.assertFalse(r.get_json()["hasAdmin"])
        self.assertFalse(r.get_json()["hasViewer"])

    def test_non_string_passwords_rejected(self):
        self._set_initial_admin()
        client = self._admin_client()
        r = self._set(client, {"admin_password": 12345, "viewer_password": None})
        self.assertEqual(r.status_code, 400)
        self.assertIn("admin_password", r.get_json()["error"])
        r = self._set(client, {"admin_password": None, "viewer_password": ["x"]})
        self.assertEqual(r.status_code, 400)
        self.assertIn("viewer_password", r.get_json()["error"])

    def test_missing_keys_rejected(self):
        self._set_initial_admin()
        client = self._admin_client()
        r = self._set(client, {"admin_password": "abc"})
        # viewer_password is missing -> expect_json rejects.
        self.assertEqual(r.status_code, 400)


class TestApiTokens(BaseTest):
    """Named API tokens: bearer credentials for agents/scripts, mapped
    onto the existing admin/viewer roles.

    Each test starts with a freshly-seeded config dir and an auth.json
    holding only the admin password (auth on). Tokens are created through
    the real POST /api/auth/tokens route so hashing + storage are exercised
    end to end. The rate limiter is reset between tests.
    """

    ADMIN_PW = "admin-pw-secret"
    VIEWER_PW = "viewer-pw-secret"

    def setUp(self):
        super().setUp()
        nb._login_failures.clear()
        import bcrypt as _bcrypt
        self._auth = {
            "secret": "test-secret",
            "admin_password_hash": _bcrypt.hashpw(
                self.ADMIN_PW.encode("utf-8"), _bcrypt.gensalt(12)
            ).decode(),
            "viewer_password_hash": _bcrypt.hashpw(
                self.VIEWER_PW.encode("utf-8"), _bcrypt.gensalt(12)
            ).decode(),
        }
        with open(nb.AUTH_FILE, "w", encoding="utf-8") as f:
            json.dump(self._auth, f)

    # --- helpers --------------------------------------------------------
    def _admin_client(self):
        client = nb.app.test_client()
        r = client.post("/api/login", json={"password": self.ADMIN_PW})
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        return client

    def _create_token(self, name="agent", role="admin"):
        """Create a token through the API as admin; return the token string."""
        client = nb.app.test_client()
        r = client.post("/api/login", json={"password": self.ADMIN_PW})
        self.assertEqual(r.status_code, 200)
        r = client.post("/api/auth/tokens", json={"name": name, "role": role})
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        return r.get_json()["token"]

    def _bearer(self, token):
        return {"Authorization": "Bearer %s" % token}

    # --- creation / listing ----------------------------------------------
    def test_create_returns_token_exactly_once(self):
        client = self._admin_client()
        r = client.post("/api/auth/tokens", json={"name": "opencode", "role": "viewer"})
        self.assertEqual(r.status_code, 200)
        body = r.get_json()
        self.assertTrue(body["ok"])
        self.assertEqual(body["name"], "opencode")
        self.assertEqual(body["role"], "viewer")
        token = body["token"]
        self.assertTrue(token.startswith("nbtk_"))
        # The issued token must never appear in any later response.
        r = client.get("/api/auth/tokens")
        listed = r.get_json()["tokens"]
        self.assertEqual([t["name"] for t in listed], ["opencode"])
        self.assertEqual(listed[0]["role"], "viewer")
        self.assertNotIn(token, r.get_data(as_text=True))
        for t in listed:
            self.assertNotIn("hash", t)
            self.assertNotIn("id", t)
            self.assertNotIn("token", t)

    def test_duplicate_name_conflict(self):
        client = self._admin_client()
        r = client.post("/api/auth/tokens", json={"name": "dup", "role": "viewer"})
        self.assertEqual(r.status_code, 200)
        r = client.post("/api/auth/tokens", json={"name": "dup", "role": "admin"})
        self.assertEqual(r.status_code, 409)

    def test_create_validation_errors(self):
        client = self._admin_client()
        for body in [
            {"name": "", "role": "admin"},                # empty name
            {"name": "has space", "role": "admin"},       # bad charset
            {"name": "/etc/bad", "role": "admin"},        # slash would break DELETE URL
            {"name": "a" * 65, "role": "admin"},          # too long
            {"name": "ok-name", "role": "root"},          # bad role
            {"role": "admin"},                            # missing name
            {"name": "ok-name"},                          # missing role
        ]:
            r = client.post("/api/auth/tokens", json=body)
            self.assertEqual(r.status_code, 400,
                "expected 400 for %r, got %s: %s" % (body, r.status_code, r.get_data(as_text=True)))

    def test_create_refused_when_auth_disabled(self):
        # No admin password -> every route is open anyway; issuing a
        # token would be meaningless so the server refuses.
        if os.path.isfile(nb.AUTH_FILE):
            os.remove(nb.AUTH_FILE)
        client = nb.app.test_client()
        r = client.post("/api/auth/tokens", json={"name": "x", "role": "admin"})
        self.assertEqual(r.status_code, 400)

    def test_create_requires_admin_role(self):
        # Anonymous -> 401 (auth is on).
        r = self.client.post("/api/auth/tokens", json={"name": "x", "role": "admin"})
        self.assertEqual(r.status_code, 401)
        # Viewer session -> 403.
        v = nb.app.test_client()
        r = v.post("/api/login", json={"password": self.VIEWER_PW})
        self.assertEqual(r.status_code, 200)
        r = v.post("/api/auth/tokens", json={"name": "x", "role": "admin"})
        self.assertEqual(r.status_code, 403)
        # Listing and revoking are admin-only too.
        r = v.get("/api/auth/tokens")
        self.assertEqual(r.status_code, 403)
        r = v.delete("/api/auth/tokens/x")
        self.assertEqual(r.status_code, 403)

    # --- bearer auth against gated routes ---------------------------------
    def test_admin_token_reads_and_writes_without_session(self):
        token = self._create_token(name="writer", role="admin")
        fresh = nb.app.test_client()   # no cookies at all
        r = fresh.get("/api/file?path=Welcome.md", headers=self._bearer(token))
        self.assertEqual(r.status_code, 200)
        self.assertIn("Welcome", r.get_json()["content"])
        r = fresh.post("/api/file", json={"path": "tok.md", "content": "via token"},
                       headers=self._bearer(token))
        self.assertEqual(r.status_code, 200)
        r = fresh.get("/api/file?path=tok.md")
        self.assertEqual(r.status_code, 401)   # no header, no session -> still gated

    def test_viewer_token_is_read_only(self):
        token = self._create_token(name="reader", role="viewer")
        fresh = nb.app.test_client()
        r = fresh.get("/api/tree", headers=self._bearer(token))
        self.assertEqual(r.status_code, 200)
        r = fresh.get("/api/search?q=Welcome", headers=self._bearer(token))
        self.assertEqual(r.status_code, 200)
        r = fresh.post("/api/file", json={"path": "x.md", "content": "y"},
                       headers=self._bearer(token))
        self.assertEqual(r.status_code, 403)
        r = fresh.delete("/api/auth/tokens/reader", headers=self._bearer(token))
        self.assertEqual(r.status_code, 403)   # viewer token can't manage tokens

    def test_invalid_token_fails_hard_no_session_fallback(self):
        # A presented-but-invalid bearer must NOT silently downgrade to a
        # valid cookie session: machine clients get a deterministic 401.
        client = self._admin_client()   # valid admin session cookie
        r = client.get("/api/tree")     # sanity: works with session alone
        self.assertEqual(r.status_code, 200)
        r = client.get("/api/tree",
                       headers=self._bearer("nbtk_" + "0" * 40))
        self.assertEqual(r.status_code, 401)
        # Garbage bearer values fail the same way.
        for value in ("garbage", "nbtk_short", ""):
            r = client.get("/api/tree", headers={"Authorization": "Bearer %s" % value})
            self.assertEqual(r.status_code, 401)

    def test_non_bearer_authorization_ignored(self):
        # Only "Bearer ..." credentials take the token path; other auth
        # schemes fall back to the session cookie as before.
        client = self._admin_client()
        r = client.get("/api/tree", headers={"Authorization": "Basic dXNlcjpwdw=="})
        self.assertEqual(r.status_code, 200)

    def test_revoked_token_stops_working(self):
        client = self._admin_client()
        r = client.post("/api/auth/tokens", json={"name": "temp", "role": "admin"})
        token = r.get_json()["token"]
        fresh = nb.app.test_client()
        r = fresh.get("/api/tree", headers=self._bearer(token))
        self.assertEqual(r.status_code, 200)
        r = client.delete("/api/auth/tokens/temp")
        self.assertEqual(r.status_code, 200)
        r = fresh.get("/api/tree", headers=self._bearer(token))
        self.assertEqual(r.status_code, 401)

    def test_delete_missing_token_404(self):
        client = self._admin_client()
        r = client.delete("/api/auth/tokens/nope")
        self.assertEqual(r.status_code, 404)

    def test_clearing_admin_password_clears_tokens(self):
        client = self._admin_client()
        r = client.post("/api/auth/tokens", json={"name": "gone", "role": "admin"})
        self.assertEqual(r.status_code, 200)
        r = client.post("/api/auth/passwords",
                        json={"admin_password": "",
                              "admin_current_password": self.ADMIN_PW,
                              "viewer_password": None})
        self.assertEqual(r.status_code, 200)
        with open(nb.AUTH_FILE, "r", encoding="utf-8") as f:
            auth = json.load(f)
        self.assertNotIn("tokens", auth)

    def test_rate_limiter_applies_to_bad_tokens(self):
        token = self._create_token(name="good", role="admin")
        fresh = nb.app.test_client()
        for _ in range(nb._LOGIN_FAIL_LIMIT):
            r = fresh.get("/api/tree", headers=self._bearer("nbtk_" + "f" * 40))
            self.assertEqual(r.status_code, 401)
        # Even the valid token is now locked out from this IP.
        r = fresh.get("/api/tree", headers=self._bearer(token))
        self.assertEqual(r.status_code, 429)


class TestAgentGuide(BaseTest):
    """/agent.md: the machine-oriented API guide for AI agents/scripts.

    The guide is plain Markdown (agent.md in the project root) served
    verbatim as text/markdown with the auth state substituted into a
    placeholder. Deliberately not gated by auth -- an agent has to be
    able to discover HOW to authenticate before it holds any credential,
    and the page carries documentation only (no notebook data, no
    secrets).
    """

    def test_serves_markdown_with_key_sections(self):
        r = self.client.get("/agent.md")
        self.assertEqual(r.status_code, 200)
        self.assertIn("text/markdown", r.headers["Content-Type"])
        body = r.get_data(as_text=True)
        for marker in (
            "Agent Guide",
            "/api/auth",
            "/api/login",
            "/api/tree",
            "/api/ls",
            "/api/file/append",
            "/api/edit",
            "/api/create",
            "upsert",
            "onConflict",
            "regex=1",
            "Authorization: Bearer nbtk_",
            "/api/auth/tokens",
            "ifModifiedSince",
            "html-live",
            "```mermaid",
            # Proprietary inline syntax for writing agents.
            "[[Target]]",
            "{{TODO: text}}",
            "{{DONE: text}}",
            "**-- Title --**",
            "- [ ]",
            # Fixed vendored versions + html-live sandbox restrictions, so
            # external agents emit only syntax the build supports and do
            # not assume blocked capabilities.
            "Mermaid **12.3**",
            "WaveDrom **3.3**",
            "KaTeX **0.16**",
            "Graphviz **2.40.1**",
            "allow-same-origin",
            "opaque origin",
            "localStorage",
        ):
            self.assertIn(marker, body, "missing %r on /agent.md page" % marker)

    def test_old_agent_url_falls_through_to_spa(self):
        # The guide moved from /agent to /agent.md; the bare /agent path
        # is no longer an API route, so it lands on the SPA catch-all.
        r = self.client.get("/agent")
        self.assertEqual(r.status_code, 200)
        self.assertIn("text/html", r.headers["Content-Type"])
        self.assertNotIn("Agent Guide", r.get_data(as_text=True))

    def test_auth_state_placeholder_substituted(self):
        # The {{auth_state}} marker must never leak to clients; the
        # served text carries the rendered state instead.
        r = self.client.get("/agent.md")
        body = r.get_data(as_text=True)
        self.assertNotIn("{{auth_state}}", body)
        self.assertIn("disabled", body)   # no auth.json in BaseTest setUp

    def test_guide_not_cached_and_no_secrets(self):
        # The rendered auth state changes with config, so the response
        # must not be cacheable; and it must never contain hashes.
        r = self.client.get("/agent.md")
        self.assertEqual(r.headers.get("Cache-Control"), "no-store")
        self.assertNotIn("admin_password_hash", r.get_data(as_text=True))

    def test_open_when_auth_enabled(self):
        import bcrypt as _bcrypt
        with open(nb.AUTH_FILE, "w", encoding="utf-8") as f:
            json.dump({
                "secret": "test-secret",
                "admin_password_hash": _bcrypt.hashpw(
                    b"admin-pw", _bcrypt.gensalt(4)).decode(),
            }, f)
        r = self.client.get("/agent.md")
        self.assertEqual(r.status_code, 200,
            "the guide must stay reachable without credentials so an "
            "unauthenticated agent can learn how to authenticate")

    def test_notice_reflects_auth_state(self):
        # Auth off -> the notice says so; on -> it warns requests will 401.
        body_off = self.client.get("/agent.md").get_data(as_text=True)
        self.assertIn("disabled", body_off)
        import bcrypt as _bcrypt
        with open(nb.AUTH_FILE, "w", encoding="utf-8") as f:
            json.dump({
                "secret": "test-secret",
                "admin_password_hash": _bcrypt.hashpw(
                    b"admin-pw", _bcrypt.gensalt(4)).decode(),
            }, f)
        body_on = self.client.get("/agent.md").get_data(as_text=True)
        self.assertIn("enabled", body_on)


class _StubOpenAIHandler(BaseHTTPRequestHandler):
    """A tiny OpenAI-compatible stand-in for the AI proxy tests.

    Records the last request (path, Authorization header, parsed body) in
    the module-level LAST_UPSTREAM dict, then either streams a canned SSE
    chat completion or returns a configurable status. The notebook tests
    point a profile at this server's loopback port and assert on what the
    relay actually forwarded.
    """

    def do_POST(self):
        import json as _json
        length = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(length) if length else b"{}"
        import app as _nb
        _nb.LAST_UPSTREAM = {
            "path": self.path,
            "auth": self.headers.get("Authorization"),
            "body": _json.loads(raw.decode("utf-8") or "{}"),
        }
        if _nb.UPSTREAM_STATUS != 200:
            detail = _json.dumps({"error": {"message": "stub says no"}}).encode()
            self.send_response(_nb.UPSTREAM_STATUS)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(detail)))
            self.end_headers()
            self.wfile.write(detail)
            return
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        # Two deltas + DONE, exactly the wire shape /v1/chat/completions
        # produces with stream=true. The client may close early (test
        # client drains the generator); a broken pipe then is harmless.
        try:
            for piece in (
                'data: {"choices":[{"delta":{"content":"hello"}}]}\n\n',
                'data: {"choices":[{"delta":{"content":" world"}}]}\n\n',
                "data: [DONE]\n\n",
            ):
                self.wfile.write(piece.encode("utf-8"))
                self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError):
            pass

    def log_message(self, fmt, *args):  # keep test output clean
        pass


class TestAiTools(BaseTest):
    """POST /api/ai/fetch and /api/ai/search: server-side web tools for
    the AI assistant. Both are admin-gated and bounded."""

    @classmethod
    def setUpClass(cls):
        import threading
        from http.server import HTTPServer
        cls.httpd = HTTPServer(("127.0.0.1", 0), _StubWebHandler)
        cls.port = cls.httpd.server_address[1]
        cls.thread = threading.Thread(
            target=cls.httpd.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()

    def setUp(self):
        super().setUp()
        nb.LAST_WEB = None

    def test_fetch_returns_body(self):
        r = self.post("/api/ai/fetch", {"url": "http://127.0.0.1:%d/page" % self.port})
        self.assertEqual(r.status_code, 200)
        body = r.get_json()
        self.assertEqual(body["url"], "http://127.0.0.1:%d/page" % self.port)
        self.assertIn("text/html", body["contentType"])
        self.assertIn("hello from stub", body["content"])
        self.assertFalse(body["truncated"])

    def test_fetch_rejects_bad_urls(self):
        for bad in ("", "not a url", "file:///etc/passwd", "ftp://x"):
            r = self.post("/api/ai/fetch", {"url": bad})
            self.assertEqual(r.status_code, 400, bad)
        r = self.post("/api/ai/fetch", {})
        self.assertEqual(r.status_code, 400)

    def test_fetch_upstream_error_is_502(self):
        r = self.post("/api/ai/fetch", {"url": "http://127.0.0.1:%d/error" % self.port})
        self.assertEqual(r.status_code, 502)

    def test_search_falls_back_when_unconfigured(self):
        # No searxngUrl configured -> the keyless Yahoo fallback answers.
        url = "http://127.0.0.1:%d/results" % self.port
        with mock.patch.object(nb, "AI_FALLBACK_SEARCH_URL", url):
            r = self.post("/api/ai/search", {"q": "hello"})
        self.assertEqual(r.status_code, 200)
        body = r.get_json()
        self.assertEqual(body["engine"], "yahoo")
        self.assertEqual(len(body["results"]), 2)
        self.assertEqual(body["results"][0]["title"], "Result One")
        # The r.search.yahoo.com wrapper is unwrapped: RU= holds the target.
        self.assertEqual(body["results"][0]["url"], "http://example.com/one")
        self.assertEqual(body["results"][0]["snippet"], "First snippet")
        # A snippet whose text follows the date chip keeps the chip's text.
        self.assertEqual(body["results"][1]["snippet"],
                         "Sep 4, 2024 · Second snippet")

    def test_search_falls_back_when_searxng_fails(self):
        self.post("/api/ai/config", {"servers": [], "default": "",
                                     "searxngUrl": "http://127.0.0.1:1"})
        url = "http://127.0.0.1:%d/results" % self.port
        with mock.patch.object(nb, "AI_FALLBACK_SEARCH_URL", url):
            r = self.post("/api/ai/search", {"q": "hello"})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.get_json()["engine"], "yahoo")

    def test_search_empty_results_is_200(self):
        # A page with no result titles is an empty result, not a failure.
        url = "http://127.0.0.1:%d/results-empty" % self.port
        with mock.patch.object(nb, "AI_FALLBACK_SEARCH_URL", url):
            r = self.post("/api/ai/search", {"q": "hello"})
        self.assertEqual(r.status_code, 200)
        body = r.get_json()
        self.assertEqual(body["engine"], "yahoo")
        self.assertEqual(body["results"], [])

    def test_search_skips_non_http_targets(self):
        # javascript: and mailto: targets in a result block are dropped.
        url = "http://127.0.0.1:%d/results-unsafe" % self.port
        with mock.patch.object(nb, "AI_FALLBACK_SEARCH_URL", url):
            r = self.post("/api/ai/search", {"q": "hello"})
        self.assertEqual(r.status_code, 200)
        body = r.get_json()
        self.assertEqual([x["title"] for x in body["results"]], ["Good"])
        self.assertEqual(body["results"][0]["url"], "http://example.com/ok")

    def test_search_skips_sponsored_results(self):
        # Sponsored blocks are Bing click trackers, not answers.
        url = "http://127.0.0.1:%d/results-ad" % self.port
        with mock.patch.object(nb, "AI_FALLBACK_SEARCH_URL", url):
            r = self.post("/api/ai/search", {"q": "hello"})
        self.assertEqual(r.status_code, 200)
        self.assertEqual([x["title"] for x in r.get_json()["results"]],
                         ["Good"])

    def test_search_falls_back_on_unexpected_json(self):
        # A JSON array (not an object) is a provider failure, not a 500.
        self.post("/api/ai/config", {
            "servers": [], "default": "",
            "searxngUrl": "http://127.0.0.1:%d/search-array" % self.port})
        with mock.patch.object(nb, "AI_FALLBACK_SEARCH_URL",
                               "http://127.0.0.1:%d/results" % self.port):
            r = self.post("/api/ai/search", {"q": "hello"})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.get_json()["engine"], "yahoo")

    def test_search_502_when_both_fail(self):
        self.post("/api/ai/config", {"servers": [], "default": "",
                                     "searxngUrl": "http://127.0.0.1:1"})
        with mock.patch.object(nb, "AI_FALLBACK_SEARCH_URL",
                               "http://127.0.0.1:1/results"):
            r = self.post("/api/ai/search", {"q": "hello"})
        self.assertEqual(r.status_code, 502)
        message = r.get_json()["error"]
        self.assertIn("searxng:", message)
        self.assertIn("fallback:", message)

    def test_search_queries_instance(self):
        self.post("/api/ai/config", {"servers": [], "default": "",
                                     "searxngUrl": "http://127.0.0.1:%d" % self.port})
        r = self.post("/api/ai/search", {"q": "embedded systems"})
        self.assertEqual(r.status_code, 200)
        body = r.get_json()
        self.assertEqual(body["query"], "embedded systems")
        self.assertEqual(body["engine"], "searxng")
        self.assertEqual(len(body["results"]), 2)
        self.assertEqual(body["results"][0]["title"], "Result One")
        self.assertIn("http://", body["results"][0]["url"])
        self.assertIn("snippet", body["results"][0])
        # The instance was queried with the JSON format + quoted query.
        self.assertIn("/search?q=", nb.LAST_WEB["path"])
        self.assertIn("format=json", nb.LAST_WEB["path"])

    def test_search_rejects_bad_query(self):
        r = self.post("/api/ai/search", {"q": ""})
        self.assertEqual(r.status_code, 400)
        r = self.post("/api/ai/search", {})
        self.assertEqual(r.status_code, 400)

    def test_tools_admin_required_when_auth_on(self):
        import bcrypt as _bcrypt
        with open(nb.AUTH_FILE, "w", encoding="utf-8") as f:
            json.dump({
                "secret": "test-secret",
                "admin_password_hash": _bcrypt.hashpw(
                    b"admin-pw", _bcrypt.gensalt(4)).decode(),
            }, f)
        self.assertEqual(
            self.post("/api/ai/fetch", {"url": "http://x"}).status_code, 401)
        self.assertEqual(
            self.post("/api/ai/search", {"q": "x"}).status_code, 401)


class _StubWebHandler(BaseHTTPRequestHandler):
    """A tiny stand-in for the fetch/search targets.

    GET /page returns a small HTML body; GET /error returns 500; GET
    /search?q=...&format=json returns a SearXNG-style JSON result list;
    GET /search-array returns a JSON array instead of the expected object;
    GET /results returns a two-result Yahoo results page, GET
    /results-empty a page with no result titles, and GET /results-unsafe a
    page whose result targets are a javascript: and a mailto: URL plus one
    http: URL, and GET /results-ad a page whose first block is a Bing
    sponsored click tracker. Records the last request path in the
    module-level LAST_WEB dict.
    """

    _RESULTS_BODY = (
        b'<html><body><ol class="dd algo">'
        b'<li><div class="dd algo algo-sr"><div class="compTitle">'
        b'<a href="https://r.search.yahoo.com/_ylt=A/RV=2/RO=10/'
        b'RU=http%3a%2f%2fexample.com%2fone/RK=2/RS=abc-">'
        b'<h3 style="display:block" class="title fc-2015C2-imp">'
        b'<span class="d-b">Result One</span></h3></a></div>'
        b'<div class="compText aAbs"><p class="fc-dustygray">'
        b'First snippet</p></div></div></li>'
        b'<li><div class="dd algo algo-sr"><div class="compTitle">'
        b'<a href="https://r.search.yahoo.com/_ylt=B/RV=2/RO=10/'
        b'RU=https%3a%2f%2fexample.com%2ftwo/RK=2/RS=def-">'
        b'<h3 class="title"><span class="d-b">Result Two</span></h3></a></div>'
        b'<div class="compText aAbs"><p class="fc-dustygray">'
        b'<span class="fc-smoke">Sep 4, 2024 \xc2\xb7 </span>'
        b'Second snippet</p></div></div></li>'
        b'</ol></body></html>'
    )
    _RESULTS_EMPTY_BODY = b'<html><body><ol class="dd algo"></ol></body></html>'
    _RESULTS_UNSAFE_BODY = (
        b'<html><body><ol class="dd algo">'
        b'<li><a href="https://r.search.yahoo.com/_ylt=C/RV=2/'
        b'RU=javascript%3aalert%281%29/RK=2/RS=x-">'
        b'<h3 class="title">Bad JS</h3></a></li>'
        b'<li><a href="https://r.search.yahoo.com/_ylt=D/RV=2/'
        b'RU=mailto%3afoo%40example.com/RK=2/RS=y-">'
        b'<h3 class="title">Bad Mail</h3></a></li>'
        b'<li><a href="https://r.search.yahoo.com/_ylt=E/RV=2/'
        b'RU=http%3a%2f%2fexample.com%2fok/RK=2/RS=z-">'
        b'<h3 class="title">Good</h3></a></li>'
        b'</ol></body></html>'
    )

    _RESULTS_AD_BODY = (
        b'<html><body><ol class="dd algo">'
        b'<li><a href="https://r.search.yahoo.com/_ylt=F/RV=2/'
        b'RU=https%3a%2f%2fwww.bing.com%2faclick%3fld%3dxyz/RK=2/RS=a-">'
        b'<h3 class="title">Sponsored</h3></a></li>'
        b'<li><a href="https://r.search.yahoo.com/_ylt=G/RV=2/'
        b'RU=https%3a%2f%2fexample.com%2fok/RK=2/RS=b-">'
        b'<h3 class="title">Good</h3></a></li>'
        b'</ol></body></html>'
    )

    def do_GET(self):
        import app as _nb
        _nb.LAST_WEB = {"path": self.path}
        if self.path.startswith("/error"):
            self.send_response(500)
            self.end_headers()
            return
        if self.path.startswith("/results-ad"):
            self._send_html(self._RESULTS_AD_BODY)
            return
        if self.path.startswith("/results-unsafe"):
            self._send_html(self._RESULTS_UNSAFE_BODY)
            return
        if self.path.startswith("/results-empty"):
            self._send_html(self._RESULTS_EMPTY_BODY)
            return
        if self.path.startswith("/results"):
            self._send_html(self._RESULTS_BODY)
            return
        if self.path.startswith("/search-array"):
            body = b"[]"
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if self.path.startswith("/search"):
            body = json.dumps({"results": [
                {"title": "Result One", "url": "http://example.com/1",
                 "content": "first snippet"},
                {"title": "Result Two", "url": "http://example.com/2",
                 "content": "second snippet"},
            ]}).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        body = b"<html><body>hello from stub</body></html>"
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _send_html(self, body):
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, fmt, *args):  # keep test output clean
        pass


class TestAiConfig(BaseTest):
    """GET/POST /api/ai/config: profiles live in config/ai.json, keys
    never echo back."""

    def test_get_empty_by_default(self):
        # Patch which so acpAgents is deterministic (all absent) rather than
        # reflecting whatever happens to be installed on the host.
        with mock.patch.object(nb.shutil, "which", return_value=None):
            code, data = self.jget("/api/ai/config")
        self.assertEqual(code, 200)
        expected_agents = [{"key": e["key"], "label": e["label"],
                            "available": False} for e in nb.ACP_KNOWN_AGENTS]
        self.assertEqual(data, {"servers": [], "default": "", "customPrompt": "",
                                "searxngUrl": "", "acp": None, "acps": [],
                                "acpAgents": expected_agents})
        # No file is created by a read.
        self.assertFalse(os.path.isfile(nb.AI_FILE))

    def test_post_roundtrip_masks_key(self):
        r = self.post("/api/ai/config", {"servers": [{
            "name": "openai", "baseUrl": "https://api.openai.com/v1/",
            "apiKey": "sk-secret", "model": "gpt-4o-mini",
        }], "default": "openai"})
        self.assertEqual(r.status_code, 200)
        body = r.get_json()
        self.assertEqual(body["default"], "openai")
        self.assertEqual(len(body["servers"]), 1)
        self.assertEqual(body["servers"][0]["name"], "openai")
        self.assertEqual(body["servers"][0]["baseUrl"], "https://api.openai.com")
        self.assertTrue(body["servers"][0]["hasKey"])
        # The cleartext key must never appear in any response.
        self.assertNotIn("sk-secret", r.get_data(as_text=True))
        # ...butmust be on disk.
        with open(nb.AI_FILE) as f:
            stored = json.load(f)
        self.assertEqual(stored["servers"][0]["api_key"], "sk-secret")

    def test_replace_secret_carries_stored_key(self):
        self.post("/api/ai/config", {"servers": [{
            "name": "p", "baseUrl": "http://x", "apiKey": "sk-1",
        }], "default": "p"})
        # Re-save with a blank key + replaceSecret: the stored key stays.
        r = self.post("/api/ai/config", {"servers": [{
            "name": "p", "baseUrl": "http://x", "apiKey": "",
            "replaceSecret": True, "model": "m2",
        }], "default": "p"})
        self.assertEqual(r.status_code, 200)
        with open(nb.AI_FILE) as f:
            stored = json.load(f)
        self.assertEqual(stored["servers"][0]["api_key"], "sk-1")
        self.assertEqual(stored["servers"][0]["model"], "m2")

    def test_base_url_trailing_v1_is_stripped(self):
        # The chat URL builder appends /v1/chat/completions itself, so a
        # base URL pasted with /v1 must be normalized on save.
        self.post("/api/ai/config", {"servers": [{
            "name": "p", "baseUrl": "http://host:1234/v1/",
        }], "default": "p"})
        with open(nb.AI_FILE) as f:
            stored = json.load(f)
        self.assertEqual(stored["servers"][0]["base_url"], "http://host:1234")
        self.assertEqual(nb._chat_url("http://host:1234"),
                         "http://host:1234/v1/chat/completions")

    def test_custom_prompt_global_roundtrip(self):
        # customPrompt is a GLOBAL setting (applies to whichever provider
        # is active): stored outside the server list, returned at the
        # config root, trimmed, and preserved when a POST omits it
        # (round-trip safety for provider-only saves).
        r = self.post("/api/ai/config", {"servers": [{
            "name": "p", "baseUrl": "http://x", "apiKey": "sk-1",
        }], "default": "p",
            "customPrompt": "  Always answer in Traditional Chinese.  "})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(
            r.get_json()["customPrompt"],
            "Always answer in Traditional Chinese.")
        with open(nb.AI_FILE) as f:
            stored = json.load(f)
        self.assertEqual(stored["custom_prompt"],
                         "Always answer in Traditional Chinese.")
        # Provider-only save (no customPrompt field) PRESERVES the prompt;
        # the key carry still works.
        r = self.post("/api/ai/config", {"servers": [{
            "name": "p", "baseUrl": "http://y", "apiKey": "",
            "replaceSecret": True,
        }], "default": "p"})
        self.assertEqual(r.get_json()["customPrompt"],
                         "Always answer in Traditional Chinese.")
        # Explicit empty string clears it.
        r = self.post("/api/ai/config", {"servers": [{
            "name": "p", "baseUrl": "http://y", "apiKey": "",
            "replaceSecret": True,
        }], "default": "p", "customPrompt": ""})
        self.assertEqual(r.get_json()["customPrompt"], "")
        # Per-server customPrompt keys are ignored (no longer a profile
        # field): the server doesn't store unknown fields.
        r = self.post("/api/ai/config", {"servers": [{
            "name": "p", "baseUrl": "http://x", "apiKey": "",
            "replaceSecret": True, "customPrompt": "ignored",
        }], "default": "p", "customPrompt": "global wins"})
        self.assertEqual(r.get_json()["customPrompt"], "global wins")
        with open(nb.AI_FILE) as f:
            stored = json.load(f)
        self.assertNotIn("custom_prompt", stored["servers"][0])
        # Oversized prompt rejected.
        r = self.post("/api/ai/config", {"servers": [{
            "name": "p", "baseUrl": "http://x",
            "apiKey": "", "replaceSecret": True,
        }], "default": "p", "customPrompt": "x" * 8001})
        self.assertEqual(r.status_code, 400)

    def test_searxng_url_global_roundtrip(self):
        # searxngUrl is a GLOBAL setting (like customPrompt): stored at the
        # config root, returned to the browser, preserved when a POST omits
        # it, and cleared when sent as "".
        r = self.post("/api/ai/config", {"servers": [], "default": "",
                                         "searxngUrl": "  https://searxng.example.com/  "})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.get_json()["searxngUrl"],
                         "https://searxng.example.com")
        with open(nb.AI_FILE) as f:
            stored = json.load(f)
        self.assertEqual(stored["searxng_url"], "https://searxng.example.com")
        # Provider-only save (no searxngUrl field) PRESERVES it.
        r = self.post("/api/ai/config", {"servers": [], "default": ""})
        self.assertEqual(r.get_json()["searxngUrl"],
                         "https://searxng.example.com")
        # Explicit empty string clears it.
        r = self.post("/api/ai/config", {"servers": [], "default": "",
                                         "searxngUrl": ""})
        self.assertEqual(r.get_json()["searxngUrl"], "")
        # Bad scheme rejected.
        r = self.post("/api/ai/config", {"servers": [], "default": "",
                                         "searxngUrl": "ftp://x"})
        self.assertEqual(r.status_code, 400)

    def test_rename_carries_key_via_replace_secret_for(self):
        # The Edit flow may change the profile name; the stored key must
        # follow via replaceSecretFor=<old name>.
        self.post("/api/ai/config", {"servers": [{
            "name": "old", "baseUrl": "http://x", "apiKey": "sk-keep",
        }], "default": "old"})
        r = self.post("/api/ai/config", {"servers": [{
            "name": "new", "baseUrl": "http://x", "apiKey": "",
            "replaceSecret": True, "replaceSecretFor": "old",
        }], "default": "new"})
        self.assertEqual(r.status_code, 200)
        with open(nb.AI_FILE) as f:
            stored = json.load(f)
        self.assertEqual(stored["servers"][0]["name"], "new")
        self.assertEqual(stored["servers"][0]["api_key"], "sk-keep")
        # The renamed server still works for chat (key attaches by name).
        self.assertEqual(nb._saved_server("new")["api_key"], "sk-keep")

    def test_validation_errors(self):
        cases = [
            # not an object
            "nope",
            # missing baseUrl
            {"name": "p"},
            # bad scheme
            {"name": "p", "baseUrl": "ftp://x"},
            # duplicate names
        ]
        r = self.post("/api/ai/config", {"servers": ["nope"]})
        self.assertEqual(r.status_code, 400)
        r = self.post("/api/ai/config", {"servers": [{"name": "p"}]})
        self.assertEqual(r.status_code, 400)
        r = self.post("/api/ai/config",
                      {"servers": [{"name": "p", "baseUrl": "ftp://x"}]})
        self.assertEqual(r.status_code, 400)
        r = self.post("/api/ai/config", {"servers": [
            {"name": "p", "baseUrl": "http://a"},
            {"name": "p", "baseUrl": "http://b"},
        ]})
        self.assertEqual(r.status_code, 400)
        # default must name one of the supplied servers
        r = self.post("/api/ai/config", {"servers": [
            {"name": "p", "baseUrl": "http://a"}], "default": "other"})
        self.assertEqual(r.status_code, 400)

    def test_admin_required_when_auth_on(self):
        import bcrypt as _bcrypt
        self._enable_auth("admin-pw")
        self.assertEqual(self.client.get("/api/ai/config").status_code, 401)
        self.assertEqual(
            self.post("/api/ai/config", {"servers": []}).status_code, 401)
        self.assertEqual(
            self.client.get("/api/ai/probe?server=x").status_code, 401)
        self.assertEqual(
            self.client.post("/api/ai/chat", json={"server": "x"}).status_code,
            401)

    # shared helper (mirrors TestAuth.setUp-ish pattern)
    def _enable_auth(self, pw):
        import bcrypt as _bcrypt
        with open(nb.AUTH_FILE, "w", encoding="utf-8") as f:
            json.dump({
                "secret": "test-secret",
                "admin_password_hash": _bcrypt.hashpw(
                    pw.encode(), _bcrypt.gensalt(4)).decode(),
            }, f)


class TestAiChat(BaseTest):
    """POST /api/ai/chat relays to the configured upstream as SSE."""

    @classmethod
    def setUpClass(cls):
        import threading
        from http.server import HTTPServer
        cls.httpd = HTTPServer(("127.0.0.1", 0), _StubOpenAIHandler)
        cls.port = cls.httpd.server_address[1]
        cls.thread = threading.Thread(
            target=cls.httpd.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()

    def setUp(self):
        super().setUp()
        nb.LAST_UPSTREAM = None
        nb.UPSTREAM_STATUS = 200
        r = self.post("/api/ai/config", {"servers": [{
            "name": "stub", "baseUrl": "http://127.0.0.1:%d" % self.port,
            "apiKey": "sk-upstream", "model": "test-model",
        }], "default": "stub"})
        assert r.status_code == 200, r.get_data(as_text=True)

    def _chat(self, body):
        return self.client.post("/api/ai/chat", json=body)

    def test_chat_relays_sse(self):
        r = self._chat({"server": "stub",
                        "messages": [{"role": "user", "content": "hi"}]})
        self.assertEqual(r.status_code, 200)
        self.assertIn("text/event-stream", r.content_type)
        body = r.get_data(as_text=True)
        self.assertIn('{"choices":[{"delta":{"content":"hello"}}]}', body)
        self.assertIn("data: [DONE]", body)
        # What the upstream actually received: the stored key + model, the
        # caller's messages, streaming on -- and NOT the "server" selector.
        up = nb.LAST_UPSTREAM
        self.assertEqual(up["path"], "/v1/chat/completions")
        self.assertEqual(up["auth"], "Bearer sk-upstream")
        self.assertEqual(up["body"]["model"], "test-model")
        self.assertEqual(up["body"]["messages"],
                         [{"role": "user", "content": "hi"}])
        self.assertTrue(up["body"]["stream"])
        self.assertNotIn("server", up["body"])

    def test_chat_unknown_server(self):
        r = self._chat({"server": "ghost",
                        "messages": [{"role": "user", "content": "x"}]})
        self.assertEqual(r.status_code, 400)

    def test_chat_validates_messages(self):
        for bad in (
            {"server": "stub"},
            {"server": "stub", "messages": []},
            {"server": "stub", "messages": ["hi"]},
            {"server": "stub", "messages": [{"role": "tool", "content": "x"}]},
            {"server": "stub", "messages": [{"role": "user"}]},
        ):
            r = self._chat(bad)
            self.assertEqual(r.status_code, 400, bad)

    def test_chat_accepts_content_part_array(self):
        # Criterion 17 (accept): a user turn may carry a content-part array
        # of text + image_url parts; it is relayed to the upstream unchanged.
        img = "data:image/png;base64," + "A" * 16
        msgs = [
            {"role": "system", "content": "sys"},
            {"role": "user", "content": [
                {"type": "text", "text": "what is this?"},
                {"type": "image_url", "image_url": {"url": img}},
            ]},
            {"role": "assistant", "content": "an image"},
        ]
        r = self._chat({"server": "stub", "messages": msgs})
        self.assertEqual(r.status_code, 200)
        up = nb.LAST_UPSTREAM
        self.assertEqual(up["body"]["messages"], msgs)
        self.assertEqual(up["body"]["model"], "test-model")
        self.assertTrue(up["body"]["stream"])
        self.assertNotIn("server", up["body"])

    def test_chat_rejects_bad_content_parts(self):
        # Criterion 17 (reject): unknown part type, wrong content shape,
        # image parts on non-user roles, bad image URLs.
        img = "data:image/png;base64,AAAA"
        for bad in (
            # unknown part type
            {"role": "user", "content": [{"type": "audio", "audio": {"url": img}}]},
            # content neither a string nor a list
            {"role": "user", "content": 123},
            {"role": "user", "content": {}},
            # empty list
            {"role": "user", "content": []},
            # part not an object
            {"role": "user", "content": ["text"]},
            # text part without a string text
            {"role": "user", "content": [{"type": "text", "text": 5}]},
            # image part on a non-user message
            {"role": "assistant",
             "content": [{"type": "image_url", "image_url": {"url": img}}]},
            {"role": "system",
             "content": [{"type": "image_url", "image_url": {"url": img}}]},
            # url not a data:image/ URL
            {"role": "user",
             "content": [{"type": "image_url",
                          "image_url": {"url": "https://x/y.png"}}]},
            {"role": "user",
             "content": [{"type": "image_url",
                          "image_url": {"url": "data:text/plain;base64,AA"}}]},
            {"role": "user",
             "content": [{"type": "image_url", "image_url": {"url": ""}}]},
            # image_url part missing its image_url object
            {"role": "user", "content": [{"type": "image_url"}]},
        ):
            r = self._chat({"server": "stub", "messages": [bad]})
            self.assertEqual(r.status_code, 400, bad)

    def test_chat_image_part_cap_is_eight(self):
        # Criterion 17 (cap): at most 8 image_url parts per user message.
        img = "data:image/png;base64,AAAA"
        part = {"type": "image_url", "image_url": {"url": img}}
        eight = [part for _ in range(8)]
        r = self._chat({"server": "stub", "messages": [
            {"role": "user", "content": eight}]})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(
            len(nb.LAST_UPSTREAM["body"]["messages"][0]["content"]), 8)
        nine = [part for _ in range(9)]
        r = self._chat({"server": "stub", "messages": [
            {"role": "user", "content": nine}]})
        self.assertEqual(r.status_code, 400)

    def test_chat_strips_per_message_extra_keys(self):
        # Criterion 17 (whitelist): only {role, content} survives, and the
        # rebuild keeps only the known part fields, so no client key leaks.
        img = "data:image/png;base64,AAAA"
        r = self._chat({"server": "stub", "messages": [
            {"role": "user",
             "name": "n", "tool_calls": [1],
             "content": [
                 {"type": "text", "text": "hi", "evil": "x"},
                 {"type": "image_url", "image_url": {"url": img, "extra": 1},
                  "junk": 2},
             ]},
        ]})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(nb.LAST_UPSTREAM["body"]["messages"], [
            {"role": "user", "content": [
                {"type": "text", "text": "hi"},
                {"type": "image_url", "image_url": {"url": img}},
            ]}])
        self.assertNotIn("server", nb.LAST_UPSTREAM["body"])

    def test_chat_image_send_writes_no_file(self):
        # Criterion 20: no server storage -- config/ai.json is byte-identical
        # and neither the config nor the data dir gains a file.
        with open(nb.AI_FILE, "rb") as f:
            cfg_before = f.read()
        config_before = set(os.listdir(nb.CONFIG_DIR))
        data_before = set(os.listdir(nb.DATA_DIR))
        img = "data:image/png;base64," + "A" * 32
        r = self._chat({"server": "stub", "messages": [
            {"role": "user", "content": [
                {"type": "text", "text": "look"},
                {"type": "image_url", "image_url": {"url": img}},
            ]}]})
        self.assertEqual(r.status_code, 200)
        with open(nb.AI_FILE, "rb") as f:
            self.assertEqual(f.read(), cfg_before)
        self.assertEqual(set(os.listdir(nb.CONFIG_DIR)), config_before)
        self.assertEqual(set(os.listdir(nb.DATA_DIR)), data_before)

    def test_request_body_cap_is_32_mib_and_413_is_json(self):
        # The 32 MiB MAX_CONTENT_LENGTH bound (R8) has a JSON 413 handler.
        self.assertEqual(nb.app.config["MAX_CONTENT_LENGTH"], 32 * 1024 * 1024)
        original = nb.app.config["MAX_CONTENT_LENGTH"]
        nb.app.config["MAX_CONTENT_LENGTH"] = 1024
        try:
            r = self._chat({"server": "stub", "messages": [
                {"role": "user", "content": "x" * 4096}]})
            self.assertEqual(r.status_code, 413)
            self.assertEqual(r.get_json(), {"error": "Request body too large"})
        finally:
            nb.app.config["MAX_CONTENT_LENGTH"] = original

    def test_chat_upstream_http_error_becomes_sse_error_event(self):
        nb.UPSTREAM_STATUS = 401
        try:
            r = self._chat({"server": "stub",
                            "messages": [{"role": "user", "content": "hi"}]})
            self.assertEqual(r.status_code, 200)  # SSE always answers 200
            body = r.get_data(as_text=True)
            self.assertIn("event: error", body)
            self.assertIn('"status": 401', body)
        finally:
            nb.UPSTREAM_STATUS = 200

    def test_probe_reports_unreachable_cleanly(self):
        # Port 1 on loopback is never listening; the probe must answer
        # 200 with ok:false (JSON), never a traceback / hang.
        self.post("/api/ai/config", {"servers": [{
            "name": "dead", "baseUrl": "http://127.0.0.1:1",
        }], "default": ""})
        r = self.client.get("/api/ai/probe?server=dead")
        self.assertEqual(r.status_code, 200)
        self.assertFalse(r.get_json()["ok"])

    def test_probe_reachable_reports_ok(self):
        r = self.client.get("/api/ai/probe?server=stub")
        self.assertEqual(r.status_code, 200)
        self.assertTrue(r.get_json()["ok"])

    def test_probe_unknown_server_404(self):
        r = self.client.get("/api/ai/probe?server=ghost")
        self.assertEqual(r.status_code, 404)

    def test_ai_config_file_is_not_gated_read_but_chat_is(self):
        # /api/ai/config is admin-only even with auth off? No: with auth
        # off everything is open BY DESIGN (same as every other admin
        # route). This test pins the contract the other way: when auth
        # is ON, chat must demand the credential like every write.
        import bcrypt as _bcrypt
        with open(nb.AUTH_FILE, "w", encoding="utf-8") as f:
            json.dump({
                "secret": "test-secret",
                "admin_password_hash": _bcrypt.hashpw(
                    b"admin-pw", _bcrypt.gensalt(4)).decode(),
            }, f)
        self.assertEqual(
            self.client.post("/api/ai/chat",
                             json={"server": "stub", "messages":
                                   [{"role": "user", "content": "x"}]}
                             ).status_code, 401)

    def test_acp_name_collision_routes_to_openai_profile(self):
        # With an ai.json server and an ACP profile sharing a name, the
        # collision disables ACP, so POST /api/ai/chat must resolve the
        # OpenAI profile and relay it -- never hand the turn to the ACP runner.
        # The ACP command is deliberately unrunnable: were it reached, the
        # response would be an in-band ACP error frame instead of the stream.
        self.write_acp({"name": "stub", "command": "/nonexistent/acp-agent",
                        "args": [], "timeout": 5})
        r = self._chat({"server": "stub",
                        "messages": [{"role": "user", "content": "hi"}]})
        self.assertEqual(r.status_code, 200)
        body = r.get_data(as_text=True)
        self.assertIn('{"choices":[{"delta":{"content":"hello"}}]}', body)
        self.assertIn("data: [DONE]", body)
        self.assertNotIn("event: error", body)
        self.assertEqual(nb.LAST_UPSTREAM["path"], "/v1/chat/completions")

def _pid_reaped(pid, deadline=5.0):
    """True once `pid` no longer exists (its parent has reaped it).

    The ACP runner enqueues the terminal event only after the spawn context
    manager has finished its teardown, so a completed turn normally means the
    child is already gone; poll anyway so a slow child-exit is not a flake.
    ESRCH means reaped; EPERM means still alive (owned by another user), which
    counts as not reaped.
    """
    end = time.time() + deadline
    while True:
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            return True
        except PermissionError:
            return False
        if time.time() >= end:
            return False
        time.sleep(0.02)


class TestAcpConfig(BaseTest):
    """config/ai.json's "acp" list: the stored ACP profiles.

    GET /api/ai/config exposes a masked view under "acp" (name + fixed type
    label + selected agent key + default flag only). Anything malformed turns
    the feature off (acp = None) without raising. The file is deliberately NOT
    POSTable: POST /api/ai/config must never create or touch it, because a
    config blob any authed client can send must not be able to choose a command
    to run.
    """

    def _write_acp(self, obj):
        self.write_acp(obj)

    def _write_ai(self, obj):
        with open(nb.AI_FILE, "w", encoding="utf-8") as f:
            json.dump(obj, f)

    def test_non_string_ai_server_name_does_not_break_config(self):
        # A hand-edited ai.json can carry a non-string name. The ACP loader
        # hashes server names, so that must not raise and 500 every AI route.
        self._write_ai({"servers": [{"name": ["not", "a", "string"],
                                     "base_url": "http://x"}],
                        "default": ""})
        self._write_acp({"name": "ok", "command": "opencode"})
        code, data = self.jget("/api/ai/config")
        self.assertEqual(code, 200)
        self.assertEqual([p["name"] for p in data["acps"]], ["ok"])

    def test_valid_file_exposed_masked(self):
        self._write_acp({"name": "  opencode  ", "command": "opencode",
                         "args": ["acp"], "default": True, "timeout": 30})
        code, data = self.jget("/api/ai/config")
        self.assertEqual(code, 200)
        self.assertEqual(data["acp"], {"name": "opencode", "model": "ACP",
                                       "hasModel": False, "agent": "",
                                       "default": True, "available": True,
                                       "editable": False})
        # Only name/model/agent/default reach the browser; the command line and
        # its cwd/env/timeout stay server-side.
        self.assertEqual(set(data["acp"]),
                         {"name", "model", "hasModel", "agent", "default",
                          "available", "editable"})
        self.assertNotIn("command", data["acp"])
        self.assertNotIn("args", data["acp"])

    def test_default_false_when_absent(self):
        self._write_acp({"name": "opencode", "command": "opencode"})
        code, data = self.jget("/api/ai/config")
        self.assertEqual(code, 200)
        self.assertEqual(data["acp"], {"name": "opencode", "model": "ACP",
                                       "hasModel": False, "agent": "",
                                       "default": False, "available": True,
                                       "editable": False})

    def test_missing_file_is_none(self):
        self.assertEqual(nb.load_acp_configs(), [])
        code, data = self.jget("/api/ai/config")
        self.assertEqual(code, 200)
        self.assertIsNone(data["acp"])

    def test_malformed_files_degrade_to_none(self):
        # Each entry is invalid per load_acp_config(); the endpoint must
        # answer 200 with acp=None, never raise.
        for bad in (
            {},                                                    # no name/command
            {"command": "opencode"},                               # no name
            {"name": "x"},                                         # no command
            {"name": "x", "command": ""},                          # blank command
            {"name": "x", "command": "c", "args": "not-a-list"},   # args not a list
            {"name": "x", "command": "c", "args": [1, 2]},         # non-string arg
            {"name": "x", "command": "c", "args": ["ok", {"x": 1}]},
            {"name": "x", "command": "c", "timeout": -1},          # bad timeout
            {"name": "x", "command": "c", "timeout": 0},
            {"name": "x", "command": "c", "timeout": "soon"},
            {"name": "x", "command": "c", "timeout": True},        # bool rejected
            {"name": "x", "command": "c", "timeout": float("nan")},   # NaN
            {"name": "x", "command": "c", "timeout": float("inf")},   # Infinity
            {"name": "x", "command": "c", "env": {"A": 1}},         # non-str env
            {"name": "x", "command": "c", "cwd": 5},                # non-str cwd
            {"name": "x", "command": "c", "default": "yes"},       # non-bool default
            "not-an-object",
            [1, 2, 3],
        ):
            with self.subTest(bad=bad):
                self.write_acp(bad)
                code, data = self.jget("/api/ai/config")
                self.assertEqual(code, 200)
                self.assertIsNone(data["acp"], "expected None for %r" % (bad,))

    def test_invalid_json_is_none(self):
        with open(nb.AI_FILE, "w", encoding="utf-8") as f:
            f.write("{ this is not json")
        code, data = self.jget("/api/ai/config")
        self.assertEqual(code, 200)
        self.assertIsNone(data["acp"])

    def test_config_post_preserves_hand_edited_profiles(self):
        # A hand-edited "command" entry survives any number of config saves
        # unchanged, is never dropped by a browser edit of another profile,
        # and cannot be taken over by a body that reuses its name.
        payload = {"name": "acpstub", "command": "python", "args": ["agent.py"],
                   "cwd": "/tmp", "env": {"A": "b"}, "default": True,
                   "timeout": 12}
        self.write_acp(payload)
        before = self.read_acp()[0]
        r = self.post("/api/ai/config", {"servers": [{
            "name": "openai", "baseUrl": "https://api.openai.com",
            "apiKey": "sk-secret", "model": "gpt-4o-mini",
        }], "default": "openai", "customPrompt": "hi"})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(self.read_acp(), [before])
        # A save that omits "acp" leaves the list exactly as it was.
        r = self.post("/api/ai/config", {"servers": [], "default": ""})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(self.read_acp(), [before])
        # Editing a browser-owned profile keeps the hand-edited one too.
        r = self.post("/api/ai/config", {
            "servers": [], "acp": [{"name": "oc", "agent": "opencode"}]})
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        entries = self.read_acp()
        self.assertEqual([e["name"] for e in entries], ["oc", "acpstub"])
        self.assertEqual(entries[1], before)
        # Reusing the hand-edited name is refused, not merged: otherwise a
        # POST could attach this entry's env/cwd to a spawnable profile.
        r = self.post("/api/ai/config", {
            "servers": [], "acp": [{"name": "acpstub", "agent": "opencode"}]})
        self.assertEqual(r.status_code, 400)
        self.assertIn("hand-edited", r.get_json()["error"])

    def test_name_collision_with_ai_profile_disables_acp(self):
        # A name shared with an ai.json profile would be a dead picker entry:
        # ai_chat resolves the OpenAI profile first, so the ACP branch could
        # never run. load_acp_config() fails closed instead.
        r = self.post("/api/ai/config", {"servers": [{
            "name": "shared", "baseUrl": "http://x", "apiKey": "k"}],
            "default": "shared"})
        self.assertEqual(r.status_code, 200)
        self._write_acp({"name": "shared", "command": "opencode",
                         "args": ["acp"]})
        code, data = self.jget("/api/ai/config")
        self.assertEqual(code, 200)
        self.assertIsNone(data["acp"])
        # A non-colliding name is still exposed...
        self._write_acp({"name": "other", "command": "opencode",
                         "args": ["acp"]})
        code, data = self.jget("/api/ai/config")
        self.assertEqual(data["acp"], {"name": "other", "model": "ACP",
                                       "hasModel": False, "agent": "",
                                       "default": False, "available": True,
                                       "editable": False})
        # ...and removing the colliding profile re-enables the entry.
        self._write_acp({"name": "shared", "command": "opencode",
                         "args": ["acp"]})
        self.post("/api/ai/config", {"servers": [], "default": ""})
        code, data = self.jget("/api/ai/config")
        self.assertEqual(data["acp"], {"name": "shared", "model": "ACP",
                                       "hasModel": False, "agent": "",
                                       "default": False, "available": True,
                                       "editable": False})

    # --- multiple profiles (stored list shape) -----------------------------
    def test_all_config_shapes_load(self):
        # The stored list is always a list in file order; the legacy
        # acp.json shapes are covered by TestAcpMigration.
        self.write_acp([{"name": "one", "command": "echo"},
                        {"name": "two", "command": "echo"}])
        code, data = self.jget("/api/ai/config")
        self.assertEqual(code, 200)
        self.assertEqual([p["name"] for p in data["acps"]], ["one", "two"])
        # The legacy scalar is the first entry that can actually launch.
        self.assertEqual(data["acp"]["name"], "one")

    def test_one_invalid_entry_is_dropped_not_the_rest(self):
        # Validation is per entry: a typo in one profile must not disable its
        # valid siblings.
        self._write_acp([
            {"name": "good", "command": "echo"},
            {"name": 123, "command": "echo"},        # bad name
            {"name": "", "command": "echo"},         # empty name
            {"name": "also-good", "command": "echo"},
        ])
        code, data = self.jget("/api/ai/config")
        self.assertEqual(code, 200)
        self.assertEqual([p["name"] for p in data["acps"]],
                         ["good", "also-good"])

    def test_duplicate_names_keep_the_first(self):
        self._write_acp([
            {"name": "dup", "command": "first"},
            {"name": "dup", "command": "second"},
        ])
        code, data = self.jget("/api/ai/config")
        self.assertEqual(code, 200)
        self.assertEqual(len(data["acps"]), 1)
        self.assertEqual(data["acps"][0]["name"], "dup")
        # The surviving profile really is the first entry.
        self.assertEqual(nb.load_acp_config()["command"], "first")

    def test_name_collision_drops_only_that_profile(self):
        # A profile sharing an ai.json server name is a dead picker entry, so
        # it is dropped; a non-colliding sibling survives.
        r = self.post("/api/ai/config", {"servers": [{
            "name": "shared", "baseUrl": "http://x", "apiKey": "k"}],
            "default": "shared"})
        self.assertEqual(r.status_code, 200)
        self._write_acp([
            {"name": "shared", "command": "echo"},
            {"name": "free", "command": "echo"},
        ])
        code, data = self.jget("/api/ai/config")
        self.assertEqual(code, 200)
        self.assertEqual([(p["name"], p["available"]) for p in data["acps"]],
                         [("shared", False), ("free", True)])
        self.assertEqual(data["acp"]["name"], "free")

    def test_model_validation(self):
        long_ok = "m" * nb.ACP_MAX_MODEL_LEN
        cases = (
            # (profile, expected public model, entry survives)
            ({"name": "p", "command": "x", "model": "  llama3  "},
             "llama3", True),
            ({"name": "p", "command": "x", "model": ""}, "ACP", True),
            ({"name": "p", "command": "x"}, "ACP", True),
            ({"name": "p", "command": "x", "model": long_ok},
             long_ok, True),
            ({"name": "p", "command": "x", "model": 123}, None, False),
            ({"name": "p", "command": "x", "model": "m" * 201},
             None, False),
        )
        for profile, expected, survives in cases:
            with self.subTest(profile=profile):
                self._write_acp(profile)
                code, data = self.jget("/api/ai/config")
                self.assertEqual(code, 200)
                if survives:
                    self.assertEqual(len(data["acps"]), 1)
                    self.assertEqual(data["acps"][0]["model"], expected)
                    self.assertEqual(data["acps"][0]["hasModel"],
                                     expected != nb.ACP_LABEL)
                else:
                    self.assertEqual([(p["available"], p["model"])
                                      for p in data["acps"]],
                                     [(False, nb.ACP_LABEL)])
                    self.assertIsNone(data["acp"])

    def test_public_profile_exposes_only_safe_keys(self):
        # command/args/env/cwd/timeout stay server-side for every profile, and
        # the legacy "acp" key is exactly the first one.
        self._write_acp([
            {"name": "one", "command": "x", "cwd": "/tmp",
             "env": {"A": "b"}, "timeout": 9},
            {"name": "two", "command": "y"},
        ])
        code, data = self.jget("/api/ai/config")
        self.assertEqual(code, 200)
        self.assertEqual([p["name"] for p in data["acps"]], ["one", "two"])
        for profile in data["acps"]:
            self.assertEqual(set(profile),
                             {"name", "model", "hasModel", "agent", "default",
                              "available", "editable"})
            for forbidden in ("command", "args", "env", "cwd", "timeout"):
                self.assertNotIn(forbidden, profile)
        self.assertEqual(data["acp"], data["acps"][0])

    # --- default resolution ----------------------------------------------
    def test_default_resolution(self):
        # (a) ai.json default names an ACP profile: it wins over the file flag.
        self._write_ai({"servers": [], "default": "p2"})
        self._write_acp([
            {"name": "p1", "command": "x", "default": False},
            {"name": "p2", "command": "x", "default": False},
        ])
        code, data = self.jget("/api/ai/config")
        self.assertEqual(code, 200)
        self.assertEqual(data["default"], "p2")
        self.assertEqual({p["name"]: p["default"] for p in data["acps"]},
                         {"p1": False, "p2": True})

        # (b) an empty ai.json default falls back to the first profile flagged
        # default:true.
        self._write_ai({"servers": [], "default": ""})
        self._write_acp([
            {"name": "p1", "command": "x"},
            {"name": "p2", "command": "x", "default": True},
        ])
        code, data = self.jget("/api/ai/config")
        self.assertEqual(code, 200)
        self.assertEqual(data["default"], "p2")
        self.assertEqual({p["name"]: p["default"] for p in data["acps"]},
                         {"p1": False, "p2": True})

        # (c) an API server default wins even when an ACP profile is flagged.
        self._write_ai({
            "servers": [{"name": "api", "base_url": "http://x",
                         "api_key": "", "model": ""}],
            "default": "api"})
        self._write_acp([{"name": "p1", "command": "x", "default": True}])
        code, data = self.jget("/api/ai/config")
        self.assertEqual(code, 200)
        self.assertEqual(data["default"], "api")
        self.assertFalse(data["acps"][0]["default"])

    def test_post_accepts_default_naming_an_acp_profile(self):
        self._write_acp({"name": "p1", "command": "x"})
        r = self.post("/api/ai/config", {"servers": [], "default": "p1"})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.get_json()["default"], "p1")
        with open(nb.AI_FILE, encoding="utf-8") as f:
            self.assertEqual(json.load(f)["default"], "p1")

    def test_post_rejects_server_colliding_with_acp_profile(self):
        # A hand-edited command profile cannot be dropped by a save, so the
        # collision is refused; a keyed profile under the same name is dead
        # and the next save removes it instead (see TestAcpWrite).
        self._write_acp({"name": "p1", "command": "x"})
        r = self.post("/api/ai/config", {"servers": [{
            "name": "p1", "baseUrl": "http://x"}]})
        self.assertEqual(r.status_code, 400)
        self.assertIn("collides with a hand-edited ACP profile",
                      r.get_json()["error"])

    def test_post_rejects_default_naming_nothing(self):
        self._write_acp({"name": "p1", "command": "x"})
        r = self.post("/api/ai/config", {"servers": [], "default": "ghost"})
        self.assertEqual(r.status_code, 400)
        self.assertIn("default is not a saved server or ACP profile",
                      r.get_json()["error"])

    # --- agent-key resolution (ACP_KNOWN_AGENTS) --------------------------
    def test_known_agent_key_resolves_command(self):
        # "agent" names a table entry; the command and args are resolved from
        # the table (absolute path from which()), not carried in the file.
        fake = "/fake/bin/opencode"
        self._write_acp({"name": "x", "agent": "opencode"})
        with mock.patch.object(nb.shutil, "which",
                               side_effect=lambda name: fake if name == "opencode"
                               else None):
            cfg = nb.load_acp_config()
            code, data = self.jget("/api/ai/config")
        self.assertEqual(cfg["agent"], "opencode")
        self.assertEqual(cfg["command"], fake)
        self.assertEqual(cfg["args"], ["acp"])
        self.assertEqual(data["acp"]["agent"], "opencode")

    def test_known_agent_missing_executable_fails_closed(self):
        # A known key whose executable is not on PATH must turn ACP off, never
        # store a command that cannot launch.
        self._write_acp({"name": "x", "agent": "opencode"})
        with mock.patch.object(nb.shutil, "which", return_value=None):
            self.assertEqual(nb.load_acp_config(), {})
            code, data = self.jget("/api/ai/config")
        self.assertEqual(code, 200)
        self.assertIsNone(data["acp"])

    def test_unknown_agent_key_fails_closed(self):
        self._write_acp({"name": "x", "agent": "definitely-not-a-known-agent"})
        with mock.patch.object(nb.shutil, "which", return_value="/somewhere"):
            self.assertEqual(nb.load_acp_config(), {})
            code, data = self.jget("/api/ai/config")
        self.assertIsNone(data["acp"])

    def test_agent_and_command_are_mutually_exclusive(self):
        # Two sources for the same argv would be an ambiguity; fail closed.
        self._write_acp({"name": "x", "agent": "opencode",
                         "command": "opencode"})
        with mock.patch.object(nb.shutil, "which", return_value="/fake/opencode"):
            self.assertEqual(nb.load_acp_config(), {})
            code, data = self.jget("/api/ai/config")
        self.assertIsNone(data["acp"])

    def test_agent_must_be_a_string(self):
        self._write_acp({"name": "x", "agent": 123})
        self.assertEqual(nb.load_acp_config(), {})

    def test_command_escape_hatch_has_empty_agent(self):
        # The command+args form is the escape hatch for an agent the table does
        # not know; it loads with agent == "".
        self._write_acp({"name": "x", "command": "/bin/echo", "args": ["hi"]})
        cfg = nb.load_acp_config()
        self.assertEqual(cfg["agent"], "")
        self.assertEqual(cfg["command"], "/bin/echo")
        self.assertEqual(cfg["args"], ["hi"])
        code, data = self.jget("/api/ai/config")
        self.assertEqual(data["acp"]["agent"], "")

    # --- detection (_detect_acp_agents) -----------------------------------
    def test_detect_agents_marks_available_and_adapter_missing(self):
        present = {"opencode": "/fake/bin/opencode", "claude": "/fake/bin/claude"}
        with mock.patch.object(nb.shutil, "which",
                               side_effect=lambda name: present.get(name)):
            agents = nb._detect_acp_agents()
            code, data = self.jget("/api/ai/config")
        by_key = {a["key"]: a for a in agents}
        self.assertEqual(len(agents), len(nb.ACP_KNOWN_AGENTS))
        for item in agents:
            self.assertEqual(set(item) - {"adapterMissing", "hint"},
                             {"key", "label", "available"})
        # (a) present adapter -> available.
        self.assertTrue(by_key["opencode"]["available"])
        self.assertNotIn("adapterMissing", by_key["opencode"])
        # (b) wrapping CLI present, adapter missing -> hint.
        self.assertFalse(by_key["claude"]["available"])
        self.assertTrue(by_key["claude"].get("adapterMissing"))
        self.assertIn("claude", by_key["claude"].get("hint", ""))
        # (c) nothing present -> unavailable, no hint.
        self.assertFalse(by_key["codex"]["available"])
        self.assertNotIn("adapterMissing", by_key["codex"])
        # The endpoint exposes the same array.
        self.assertEqual(data["acpAgents"], agents)

    def test_detect_agents_is_a_read_only_path_lookup(self):
        # detection must only resolve bare names against PATH; nothing runs.
        calls = []

        def fake_which(name):
            calls.append(name)
            return None

        with mock.patch.object(nb.shutil, "which", side_effect=fake_which):
            agents = nb._detect_acp_agents()
            bogus = nb._acp_agent_command(
                {"commands": ("definitely-not-a-real-binary-xyz",), "args": ()})
        self.assertIsNone(bogus)
        self.assertTrue(calls)
        # Every probe was a bare command name, never a path or a shell string.
        for name in calls:
            self.assertNotIn("/", name)
            self.assertNotIn(" ", name)
        self.assertTrue(all(a["available"] is False for a in agents))


class TestAcpChat(BaseTest):
    """POST /api/ai/chat driven through the ACP branch (ai.json "acp").

    Every turn spawns one stub agent subprocess (tests/fixtures/
    stub_acp_agent.py -- stdlib-only, newline-delimited JSON-RPC on stdio).
    A per-test pidfile records the child's PID so each test can prove the
    backend reaped it. No real agent (`opencode` or otherwise) is ever run.
    """

    STUB = os.path.join(ROOT, "tests", "fixtures", "stub_acp_agent.py")
    SERVER = "acpstub"
    # Real magic bytes: the server checks the payload against its declared
    # media type. PNG is 10 bytes, JPEG 6, so a block's decoded length is
    # visible in the stub's streamed description.
    IMAGE_PNG = "data:image/png;base64," + base64.b64encode(
        b"\x89PNG\r\n\x1a\nab").decode("ascii")
    IMAGE_JPEG = "data:image/jpeg;base64," + base64.b64encode(
        b"\xff\xd8\xffabc").decode("ascii")

    def setUp(self):
        super().setUp()
        self._pidfile = os.path.join(nb.CONFIG_DIR, "acp-stub.pid")
        self._configure_acp()

    # --- helpers --------------------------------------------------------
    def _configure_acp(self, mode="normal", timeout=15, command=None,
                       args=None, name=None, model=None):
        if args is None:
            args = [self.STUB, "--mode", mode, "--pidfile", self._pidfile]
        cfg = {"name": name or self.SERVER,
               "command": sys.executable if command is None else command,
               "args": args,
               "cwd": nb.DATA_DIR,
               "timeout": timeout}
        if model is not None:
            cfg["model"] = model
        self.write_acp(cfg)

    def _configure_acp_agent(self, key, timeout=15, name=None):
        """Store the key-based form (no command/args) in config/ai.json."""
        cfg = {"name": name or self.SERVER, "agent": key,
               "cwd": nb.DATA_DIR, "timeout": timeout}
        self.write_acp(cfg)

    def _chat(self, body):
        return self.client.post("/api/ai/chat", json=body)

    def _write_config(self, obj):
        """Overwrite config/config.json (the frontend state blob)."""
        with open(nb.CONFIG_FILE, "w", encoding="utf-8") as f:
            json.dump(obj, f)

    def _write_ai_custom_prompt(self, text):
        """Set the global custom prompt in config/ai.json, keeping the rest."""
        data = self.read_ai()
        data["custom_prompt"] = text
        data.setdefault("servers", [])
        self.write_ai(data)

    def _user_turn(self, text="hello"):
        return {"server": self.SERVER,
                "messages": [{"role": "user", "content": text}]}

    def _image_turn(self, urls, text="look", tail=None):
        """A user turn carrying text plus one image_url part per data URL.

        `tail` appends a second role:"user" message (the shape the client's
        tool loop produces) to prove it does not hide the image turn.
        """
        messages = [{"role": "user", "content": [
            {"type": "text", "text": text},
            *[{"type": "image_url", "image_url": {"url": u}} for u in urls],
        ]}]
        if tail:
            messages.append({"role": "user", "content": tail})
        return {"server": self.SERVER, "messages": messages}

    def _assert_reaped(self, deadline=5.0):
        """The stub writes its PID before doing anything; assert it is gone.

        `deadline` is how long to wait for reaping. The fixed agent path
        completes its kill ladder *before* reporting the turn done, so the
        default is generous but an eof test can pass a tight value to prove
        the child was already gone when the terminal event arrived.
        """
        if not os.path.exists(self._pidfile):
            self.fail("stub pidfile was never written")
        with open(self._pidfile, "r", encoding="utf-8") as f:
            pid = int(f.read().strip())
        self.assertTrue(_pid_reaped(pid, deadline),
                        "stub child %d was not reaped" % pid)

    # --- key-based launch -------------------------------------------------
    def test_agent_key_launches_agent_end_to_end(self):
        # Key-based config: "agent": "opencode" with no command. which() is
        # faked to resolve the key to a wrapper that logs its argv and runs the
        # stub, proving the table path really resolves and launches an agent
        # (and that the table's args are the ones passed).
        import shlex
        argv_log = os.path.join(nb.CONFIG_DIR, "wrapper-argv.txt")
        wrapper = os.path.join(nb.CONFIG_DIR, "fake-opencode")
        wrapper_src = (
            "#!/bin/sh\n"
            "printf '%s\\n' \"$@\" > " + shlex.quote(argv_log) + "\n"
            "exec " + shlex.quote(sys.executable) + " "
            + shlex.quote(self.STUB) + " --mode normal --pidfile "
            + shlex.quote(self._pidfile) + "\n"
        )
        with open(wrapper, "w", encoding="utf-8") as f:
            f.write(wrapper_src)
        os.chmod(wrapper, 0o755)

        self._configure_acp_agent("opencode")
        with mock.patch.object(nb.shutil, "which",
                               side_effect=lambda name: wrapper if name == "opencode"
                               else None):
            r = self._chat(self._user_turn())
            body = r.get_data(as_text=True)
        self.assertEqual(r.status_code, 200)
        self.assertIn('{"choices":[{"delta":{"content":"Hello"}}]}', body)
        self.assertIn('{"choices":[{"delta":{"content":" world"}}]}', body)
        self.assertIn("data: [DONE]", body)
        self.assertNotIn("event: error", body)
        # The wrapper saw exactly the table's args for the opencode entry.
        with open(argv_log, encoding="utf-8") as f:
            self.assertEqual(f.read().split(), ["acp"])
        self._assert_reaped()

    # --- happy path ------------------------------------------------------
    def test_chat_streams_two_deltas_then_done(self):
        r = self._chat(self._user_turn())
        self.assertEqual(r.status_code, 200)
        self.assertIn("text/event-stream", r.content_type)
        body = r.get_data(as_text=True)
        self.assertIn('{"choices":[{"delta":{"content":"Hello"}}]}', body)
        self.assertIn('{"choices":[{"delta":{"content":" world"}}]}', body)
        self.assertIn("data: [DONE]", body)
        # No in-band error frame on the success path.
        self.assertNotIn("event: error", body)
        self._assert_reaped()

    def test_configured_model_is_negotiated_end_to_end(self):
        # A profile's configured model reaches the agent: the SSE text carries
        # the model the stub negotiated after session/new.
        self._configure_acp(mode="model", model="stub-other")
        r = self._chat(self._user_turn())
        self.assertEqual(r.status_code, 200)
        body = r.get_data(as_text=True)
        self.assertIn('{"choices":[{"delta":{"content":"model=stub-other"}}]}',
                      body)
        self.assertIn("data: [DONE]", body)
        self.assertNotIn("event: error", body)
        self._assert_reaped()

    def test_configured_model_without_option_is_inband_error(self):
        # An agent that advertises no model option must fail the turn in-band
        # rather than silently running a different model.
        self._configure_acp(mode="nomodel", model="stub-other")
        r = self._chat(self._user_turn())
        self.assertEqual(r.status_code, 200)
        body = r.get_data(as_text=True)
        self.assertIn("event: error", body)
        self.assertIn("ACP agent does not expose a model option", body)
        self._assert_reaped()

    def test_tool_call_update_streams_a_trace_frame(self):
        # A tool_call update becomes a namespaced trace frame the panel renders
        # as a trace line; the text deltas and [DONE] must be unaffected.
        self._configure_acp(mode="trace")
        r = self._chat(self._user_turn())
        self.assertEqual(r.status_code, 200)
        body = r.get_data(as_text=True)
        self.assertIn('{"acp":"trace","text":"Running a shell command"}', body)
        self.assertIn('{"choices":[{"delta":{"content":"Hello"}}]}', body)
        self.assertIn('{"choices":[{"delta":{"content":" world"}}]}', body)
        self.assertIn("data: [DONE]", body)
        self.assertNotIn("event: error", body)
        self._assert_reaped()

    def test_system_message_dropped_from_flattened_prompt(self):
        # The ACP agent brings its own system prompt, so the client drops
        # system turns before flattening. The echo stub returns the exact
        # prompt it received, so the system text must be absent from the
        # stream while the user/assistant turns survive, labelled.
        self._configure_acp(mode="echo")
        r = self._chat({"server": self.SERVER, "messages": [
            {"role": "system", "content": "SYS-SECRET-INSTRUCTION"},
            {"role": "user", "content": "user-visible-turn"},
            {"role": "assistant", "content": "prior-reply"},
        ]})
        self.assertEqual(r.status_code, 200)
        body = r.get_data(as_text=True)
        self.assertIn("User: user-visible-turn", body)
        self.assertIn("Assistant: prior-reply", body)
        self.assertNotIn("SYS-SECRET-INSTRUCTION", body)
        self.assertNotIn("System:", body)
        self._assert_reaped()

    # --- context preamble -------------------------------------------------
    def test_preamble_reaches_agent_with_open_file_and_custom_prompt(self):
        # The dropped system turn's context is rebuilt into the ACP prompt: the
        # fixed lead, the open note from config/config.json, and the global
        # custom prompt from config/ai.json. The echo stub returns the exact
        # prompt it received.
        self._configure_acp(mode="echo")
        self._write_config({"activeFile": "notes/open.md"})
        self._write_ai_custom_prompt("CUSTOM-INSTRUCTION-XYZ")
        r = self._chat(self._user_turn("hello there"))
        self.assertEqual(r.status_code, 200)
        body = r.get_data(as_text=True)
        self.assertIn(nb.ACP_CONTEXT_PREAMBLE, body)
        self.assertIn("The note currently open: notes/open.md", body)
        self.assertIn("CUSTOM-INSTRUCTION-XYZ", body)
        self.assertIn("User: hello there", body)
        self._assert_reaped()

    def test_preamble_degrades_to_fixed_lead_when_context_absent(self):
        # No activeFile and no custom prompt -> only the fixed lead.
        self._configure_acp(mode="echo")
        self._write_config({})
        self._write_ai_custom_prompt("")
        r = self._chat(self._user_turn())
        self.assertEqual(r.status_code, 200)
        body = r.get_data(as_text=True)
        self.assertIn(nb.ACP_CONTEXT_PREAMBLE, body)
        self.assertNotIn("The note currently open:", body)
        self.assertEqual(body.count(nb.ACP_CONTEXT_PREAMBLE), 1)
        self._assert_reaped()

    def test_preamble_prepended_once_even_with_prior_turns(self):
        # The preamble is prepended once per turn, not per message: a
        # multi-turn transcript still carries exactly one copy of the lead.
        self._configure_acp(mode="echo")
        self._write_config({"activeFile": "notes/open.md"})
        self._write_ai_custom_prompt("")
        r = self._chat({"server": self.SERVER, "messages": [
            {"role": "user", "content": "first question"},
            {"role": "assistant", "content": "first answer"},
            {"role": "user", "content": "second question"},
        ]})
        self.assertEqual(r.status_code, 200)
        body = r.get_data(as_text=True)
        self.assertEqual(body.count(nb.ACP_CONTEXT_PREAMBLE), 1)
        self.assertIn("User: first question", body)
        self.assertIn("Assistant: first answer", body)
        self.assertIn("User: second question", body)
        self._assert_reaped()

    # --- validation / routing -------------------------------------------
    def test_image_attachment_reaches_agent(self):
        self._configure_acp(mode="image")
        r = self._chat(self._image_turn([self.IMAGE_PNG]))
        self.assertEqual(r.status_code, 200)
        body = r.get_data(as_text=True)
        # The text block comes first, then one image block with the sender's
        # mime type and the decoded payload length.
        self.assertIn(
            '{"choices":[{"delta":{"content":'
            '"blocks=text,image:image/png:10"}}]}', body)
        self.assertIn("data: [DONE]", body)
        self.assertNotIn("event: error", body)
        self._assert_reaped()

    def test_two_images_keep_their_order(self):
        self._configure_acp(mode="image")
        r = self._chat(self._image_turn([self.IMAGE_PNG, self.IMAGE_JPEG]))
        body = r.get_data(as_text=True)
        self.assertIn(
            '{"choices":[{"delta":{"content":'
            '"blocks=text,image:image/png:10,image:image/jpeg:6"}}]}', body)
        self.assertNotIn("event: error", body)

    def test_tool_follow_up_after_an_image_turn_keeps_the_blocks(self):
        # The client's tool loop appends a role:"user" follow-up that carries
        # no image. The newest image-bearing turn must still supply the blocks.
        self._configure_acp(mode="image")
        r = self._chat(self._image_turn(
            [self.IMAGE_PNG], tail="(tool result) read -> ok"))
        body = r.get_data(as_text=True)
        self.assertIn(
            '{"choices":[{"delta":{"content":'
            '"blocks=text,image:image/png:10"}}]}', body)
        self.assertNotIn("event: error", body)

    def test_a_turn_without_images_sends_one_text_block(self):
        self._configure_acp(mode="image")
        r = self._chat(self._user_turn())
        body = r.get_data(as_text=True)
        self.assertIn('{"choices":[{"delta":{"content":"blocks=text"}}]}',
                      body)
        self.assertNotIn("event: error", body)

    def test_agent_without_image_capability_still_receives_the_block(self):
        # No capability gate: the block goes out even when the agent advertises
        # image=false, and an agent that accepts it completes normally.
        self._configure_acp(mode="image-nocap")
        r = self._chat(self._image_turn([self.IMAGE_PNG]))
        body = r.get_data(as_text=True)
        self.assertIn(
            '{"choices":[{"delta":{"content":'
            '"blocks=text,image:image/png:10"}}]}', body)
        self.assertNotIn("event: error", body)

    def test_image_rejection_names_the_missing_capability(self):
        self._configure_acp(mode="image-reject")
        r = self._chat(self._image_turn([self.IMAGE_PNG]))
        body = r.get_data(as_text=True)
        self.assertIn("event: error", body)
        self.assertIn("ACP agent does not accept image attachments", body)
        self.assertNotIn("data: [DONE]", body)

    def test_image_refusal_names_the_missing_capability(self):
        # A refused block arrives as a normal result with stopReason
        # "refusal", not as an error.
        self._configure_acp(mode="image-refuse")
        r = self._chat(self._image_turn([self.IMAGE_PNG]))
        body = r.get_data(as_text=True)
        self.assertIn("event: error", body)
        self.assertIn("ACP agent does not accept image attachments", body)

    def test_prompt_failure_with_image_capability_stays_generic(self):
        # Negative control for the image wording: the agent advertises image
        # support, so a prompt failure is not blamed on the image.
        self._configure_acp(mode="image-error")
        r = self._chat(self._image_turn([self.IMAGE_PNG]))
        body = r.get_data(as_text=True)
        self.assertIn("event: error", body)
        self.assertIn("ACP turn failed", body)
        self.assertNotIn("does not accept image attachments", body)

    def test_silent_capability_does_not_blame_the_image(self):
        # No promptCapabilities at all: the SDK fills a default (image false),
        # but silence is "unknown", so a prompt failure keeps its generic
        # wording instead of claiming the agent refuses images.
        self._configure_acp(mode="image-silent-error")
        r = self._chat(self._image_turn([self.IMAGE_PNG]))
        body = r.get_data(as_text=True)
        self.assertIn("event: error", body)
        self.assertIn("ACP turn failed", body)
        self.assertNotIn("does not accept image attachments", body)

    def test_only_the_newest_image_turn_is_sent(self):
        # An image on an earlier turn must not ride along with a newer one.
        self._configure_acp(mode="image")
        body = {"server": self.SERVER, "messages": [
            {"role": "user", "content": [
                {"type": "text", "text": "first"},
                {"type": "image_url", "image_url": {"url": self.IMAGE_PNG}},
            ]},
            {"role": "assistant", "content": "got it"},
            {"role": "user", "content": [
                {"type": "text", "text": "second"},
                {"type": "image_url", "image_url": {"url": self.IMAGE_JPEG}},
            ]},
        ]}
        r = self._chat(body)
        text = r.get_data(as_text=True)
        self.assertIn('"blocks=text,image:image/jpeg:6"', text)
        self.assertNotIn("image/png:10", text)

    def test_null_capabilities_do_not_break_the_turn(self):
        # "agentCapabilities": null must not raise in the client's capability
        # read (every level of the SDK model is Optional).
        self._configure_acp(mode="capnull")
        r = self._chat(self._user_turn())
        body = r.get_data(as_text=True)
        self.assertEqual(r.status_code, 200)
        self.assertIn('{"choices":[{"delta":{"content":"Hello"}}]}', body)
        self.assertIn("data: [DONE]", body)

    def test_invalid_image_urls_are_rejected_before_spawn(self):
        self._configure_acp(mode="image")
        cases = {
            "svg": ("data:image/svg+xml;base64,YWJjZA==",
                    "must be a data:image/"),
            "bmp": ("data:image/bmp;base64,YWJjZA==",
                    "must be a data:image/"),
            "no-base64": ("data:image/png,YWJjZA==",
                          "must be a data:image/"),
            "empty": ("data:image/png;base64,", "not valid base64"),
            "space": ("data:image/png;base64,YWJj ZA==",
                      "not valid base64"),
            "not-base64": ("data:image/png;base64,!!!!",
                           "not valid base64"),
            "wrong-signature": ("data:image/png;base64,YWJjZA==",
                                "does not match its media type"),
        }
        for label, (url, message) in cases.items():
            with self.subTest(label):
                r = self._chat(self._image_turn([url]))
                self.assertEqual(r.status_code, 400)
                self.assertIn(message, r.get_json()["error"])
                self.assertFalse(os.path.exists(self._pidfile))

    def test_image_byte_caps_are_enforced(self):
        self._configure_acp(mode="image")
        png8 = "data:image/png;base64," + base64.b64encode(
            b"\x89PNG\r\n\x1a\n").decode("ascii")
        # At-cap passes, cap+1 is 400: pins `>` rather than `>=`.
        with mock.patch.object(nb, "ACP_MAX_IMAGE_BYTES", 8):
            r = self._chat(self._image_turn([png8]))
            self.assertEqual(r.status_code, 200)
        with mock.patch.object(nb, "ACP_MAX_IMAGE_BYTES", 7):
            r = self._chat(self._image_turn([png8]))
        self.assertEqual(r.status_code, 400)
        self.assertIn("each", r.get_json()["error"])

        with mock.patch.object(nb, "ACP_MAX_IMAGE_TOTAL_BYTES", 20):
            r = self._chat(self._image_turn([self.IMAGE_PNG, self.IMAGE_PNG]))
            self.assertEqual(r.status_code, 200)
        with mock.patch.object(nb, "ACP_MAX_IMAGE_TOTAL_BYTES", 19):
            r = self._chat(self._image_turn([self.IMAGE_PNG, self.IMAGE_PNG]))
        self.assertEqual(r.status_code, 400)
        self.assertIn("per turn", r.get_json()["error"])

    def test_image_cap_message_reports_the_real_limit(self):
        # The unpatched wording is part of the HTTP contract.
        self._configure_acp(mode="image")
        oversize = base64.b64encode(
            b"\x89PNG\r\n\x1a\n" + b"\0" * nb.ACP_MAX_IMAGE_BYTES
        ).decode("ascii")
        r = self._chat(self._image_turn([
            "data:image/png;base64," + oversize]))
        self.assertEqual(r.status_code, 400)
        self.assertIn("limited to 4 MiB each", r.get_json()["error"])
        self.assertFalse(os.path.exists(self._pidfile))

    def test_a_multi_megabyte_image_round_trips(self):
        # The transport must carry one large NDJSON line intact (the base64 of
        # a 3 MiB payload is ~4 MiB), and the agent must decode all of it.
        self._configure_acp(mode="image", timeout=30)
        size = 3 * 1024 * 1024
        payload = base64.b64encode(
            b"\x89PNG\r\n\x1a\n" + b"\0" * (size - 8)).decode("ascii")
        url = "data:image/png;base64," + payload
        r = self._chat(self._image_turn([url]))
        body = r.get_data(as_text=True)
        self.assertIn(
            '"blocks=text,image:image/png:%d"' % size, body)
        self.assertIn("data: [DONE]", body)
        self.assertNotIn("event: error", body)

    def test_system_only_messages_rejected_400(self):
        # A transcript of only system turns flattens to an empty prompt; the
        # branch rejects it before spawning anything.
        r = self._chat({"server": self.SERVER, "messages": [
            {"role": "system", "content": "instructions only"}]})
        self.assertEqual(r.status_code, 400)
        self.assertIn("require at least one user or assistant message",
                      r.get_json()["error"])
        self.assertFalse(os.path.exists(self._pidfile))

    def test_unknown_server_does_not_fall_through_to_acp(self):
        # A name that matches neither an OpenAI profile nor the ACP profile
        # is a plain 400; it must not be handed to the ACP runner.
        r = self._chat({"server": "ghost",
                        "messages": [{"role": "user", "content": "x"}]})
        self.assertEqual(r.status_code, 400)
        self.assertEqual(r.get_json()["error"], "Unknown or missing server")
        self.assertFalse(os.path.exists(self._pidfile))
        # Sanity: the configured ACP name DOES route to ACP (so "ghost" is
        # genuinely unmatched, not a broken config).
        r = self._chat(self._user_turn())
        self.assertEqual(r.status_code, 200)
        self.assertIn("data: [DONE]", r.get_data(as_text=True))
        self._assert_reaped()

    # --- failure paths (must be in-band SSE, never a 500) ----------------
    def test_bad_command_is_inband_error_not_500(self):
        # The backend deliberately returns a generic message and logs the
        # specifics server-side (a security fix), so the configured command
        # line must not appear in the response.
        bad = "/nonexistent/no-such-acp-binary"
        self._configure_acp(command=bad, args=[])
        r = self._chat(self._user_turn())
        self.assertEqual(r.status_code, 200)          # SSE always answers 200
        body = r.get_data(as_text=True)
        self.assertIn("event: error", body)
        self.assertIn('"error": true', body)
        self.assertIn("ACP agent failed to start", body)
        self.assertNotIn(bad, body)
        self.assertNotIn("command not found", body)

    def test_protocol_version_mismatch_names_both_versions(self):
        self._configure_acp(mode="mismatch")
        r = self._chat(self._user_turn())
        self.assertEqual(r.status_code, 200)
        body = r.get_data(as_text=True)
        self.assertIn("event: error", body)
        self.assertIn("protocol version mismatch", body)
        self.assertIn("offered 2", body)
        self.assertIn("requires 1", body)
        self._assert_reaped()

    def test_eof_ignoring_agent_is_reaped_before_done(self):
        # Regression for the orphaned-child bug: the agent answers the prompt
        # normally but then ignores stdin EOF and SIGTERM, so only the SDK's
        # escalate-to-kill ladder ends it. The backend must run that ladder to
        # completion *before* it reports the turn done, or a `run_turn` whose
        # finally cancels the task orphans the child.
        #
        # Discriminating check: the child must already be gone when the
        # terminal event is delivered. Under the pre-fix ordering the terminal
        # was enqueued inside the spawn context, the caller returned at once,
        # and the still-running child (4s of teardown ahead of it) would fail a
        # 1.0s reaping deadline.
        self._configure_acp(mode="eof")
        r = self._chat(self._user_turn())
        self.assertEqual(r.status_code, 200)
        body = r.get_data(as_text=True)
        self.assertIn('{"choices":[{"delta":{"content":"Hello"}}]}', body)
        self.assertIn("data: [DONE]", body)
        self._assert_reaped(deadline=1.0)

    def test_permission_request_is_auto_allowed(self):
        # The agent asks for permission (offering one allow_once option); the
        # client's trusted single-user auto-allow must pick it so the turn
        # completes. The stub echoes the decision it received.
        self._configure_acp(mode="perm")
        r = self._chat(self._user_turn())
        self.assertEqual(r.status_code, 200)
        body = r.get_data(as_text=True)
        self.assertIn("perm outcome=selected option=allow-1", body)
        self.assertIn("data: [DONE]", body)
        self.assertNotIn("event: error", body)
        self._assert_reaped()

    def test_client_bound_fs_terminal_and_elicitation_are_refused(self):
        # The client advertises no fs/terminal capability and does not enable
        # the unstable elicitation route, so an agent request for any of them
        # must come back as a JSON-RPC method-not-found error and must not hang
        # the turn. The stub reports all three codes. The SDK warns that
        # elicitation/create is unstable before refusing it; silence that one
        # expected warning so the passing test stays quiet.
        self._configure_acp(mode="cap")
        import warnings
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", UserWarning)
            r = self._chat(self._user_turn())
            body = r.get_data(as_text=True)
        self.assertEqual(r.status_code, 200)
        self.assertIn("cap fs=error/-32601 term=error/-32601 elic=error/-32601",
                      body)
        self.assertIn("data: [DONE]", body)
        self._assert_reaped()

    def test_crash_before_initialize_is_inband_error(self):
        self._configure_acp(mode="crash")
        r = self._chat(self._user_turn())
        self.assertEqual(r.status_code, 200)
        body = r.get_data(as_text=True)
        self.assertIn("event: error", body)
        self.assertIn('"error": true', body)
        self._assert_reaped()

    def test_junk_line_before_valid_response_is_skipped(self):
        # A malformed line must be ignored by the NDJSON reader, not abort
        # the turn; the valid response that follows still completes it.
        # The SDK logs the skipped line via logging.exception; silence it so
        # the passing test doesn't print a traceback.
        self._configure_acp(mode="junk")
        import logging
        previous = logging.root.manager.disable
        logging.disable(logging.CRITICAL)
        try:
            r = self._chat(self._user_turn())
            body = r.get_data(as_text=True)
        finally:
            logging.disable(previous)
        self.assertEqual(r.status_code, 200)
        self.assertIn('{"choices":[{"delta":{"content":"Hello"}}]}', body)
        self.assertIn("data: [DONE]", body)
        self._assert_reaped()

    def test_hung_agent_times_out_and_is_reaped(self):
        # The `hang` stub never answers session/prompt; the turn must fail
        # in-band after the small timeout and the child must be reaped.
        self._configure_acp(mode="hang", timeout=2)
        start = time.time()
        r = self._chat(self._user_turn())
        self.assertEqual(r.status_code, 200)
        body = r.get_data(as_text=True)
        self.assertIn("event: error", body)
        self.assertIn("timed out", body)
        self.assertLess(time.time() - start, 30)
        self._assert_reaped()

    def test_missing_sdk_degrades_to_inband_error(self):
        # A missing agent-client-protocol package must disable only ACP: the
        # route answers 200 with one in-band error frame, never a 500.
        from unittest import mock
        with mock.patch.dict(sys.modules, {"acp_client": None}):
            r = self._chat(self._user_turn())
        self.assertEqual(r.status_code, 200)
        body = r.get_data(as_text=True)
        self.assertIn("event: error", body)
        self.assertIn("agent-client-protocol", body)
        self.assertFalse(os.path.exists(self._pidfile))

    # --- authorization ---------------------------------------------------
    def test_viewer_token_is_rejected(self):
        import bcrypt as _bcrypt
        nb._login_failures.clear()
        with open(nb.AUTH_FILE, "w", encoding="utf-8") as f:
            json.dump({
                "secret": "test-secret",
                "admin_password_hash": _bcrypt.hashpw(
                    b"admin-pw", _bcrypt.gensalt(4)).decode(),
                "viewer_password_hash": _bcrypt.hashpw(
                    b"viewer-pw", _bcrypt.gensalt(4)).decode(),
            }, f)
        body = self._user_turn()
        # No credential -> 401 (route is @admin_required).
        self.assertEqual(self.client.post("/api/ai/chat", json=body).status_code,
                         401)
        # Mint a viewer token as admin.
        admin = nb.app.test_client()
        self.assertEqual(
            admin.post("/api/login", json={"password": "admin-pw"}).status_code,
            200)
        tok = admin.post("/api/auth/tokens",
                         json={"name": "viewer-tok", "role": "viewer"})
        self.assertEqual(tok.status_code, 200, tok.get_data(as_text=True))
        token = tok.get_json()["token"]
        fresh = nb.app.test_client()
        r = fresh.post("/api/ai/chat", json=body,
                       headers={"Authorization": "Bearer %s" % token})
        self.assertEqual(r.status_code, 403)
        # No agent was spawned for the rejected viewer request.
        self.assertFalse(os.path.exists(self._pidfile))


class TestAcpClient(unittest.TestCase):
    """Direct unit tests for acp_client.run_turn (no Flask app involved).

    These cover paths the SSE-level tests only reach indirectly and cheaply:
    the exactly-one-terminal-event invariant, the generic dead-agent error,
    the timeout error, and the version-mismatch message. `acp_client` is
    imported lazily so collection still works if the SDK is absent.
    """

    STUB = os.path.join(ROOT, "tests", "fixtures", "stub_acp_agent.py")

    def _run(self, mode, timeout=15, command=None, args=None, prompt="User: hi",
             model=None, env=None, images=()):
        import acp_client
        if args is None:
            args = [self.STUB, "--mode", mode]
        return list(acp_client.run_turn(
            sys.executable if command is None else command,
            args=args, cwd=tempfile.gettempdir(), env=env, model=model,
            prompt=prompt, timeout=timeout, images=images))

    @staticmethod
    def _terminals(events):
        return [e for e in events if e.get("type") in ("done", "error")]

    def test_normal_turn_has_exactly_one_terminal_event(self):
        events = self._run("normal")
        terminals = self._terminals(events)
        self.assertEqual(len(terminals), 1)
        self.assertIs(terminals[0], events[-1])
        self.assertEqual(terminals[0]["type"], "done")
        self.assertEqual(terminals[0]["stopReason"], "end_turn")

    def test_images_are_sent_after_the_text_block(self):
        # The client passes the payload through untouched; only the server
        # validates the signature, so any base64 is fine here.
        events = self._run("image", images=[("image/png", "YWJjZA==")])
        text = "".join(e["text"] for e in events if e.get("type") == "text")
        self.assertEqual(text, "blocks=text,image:image/png:4")
        self.assertEqual(self._terminals(events)[0]["type"], "done")

    def test_no_images_sends_exactly_one_text_block(self):
        events = self._run("image")
        text = "".join(e["text"] for e in events if e.get("type") == "text")
        self.assertEqual(text, "blocks=text")

    def test_null_agent_capabilities_do_not_fail_the_turn(self):
        terminal = self._terminals(self._run("capnull"))[0]
        self.assertEqual(terminal["type"], "done")

    def test_mismatch_turn_has_exactly_one_terminal_event(self):
        terminals = self._terminals(self._run("mismatch"))
        self.assertEqual(len(terminals), 1)
        self.assertEqual(terminals[0]["type"], "error")

    def test_dead_agent_yields_single_generic_error(self):
        bad = "/nonexistent/no-such-acp-binary"
        events = self._run("normal", command=bad, args=[])
        terminals = self._terminals(events)
        self.assertEqual(len(terminals), 1)
        self.assertEqual(terminals[0]["type"], "error")
        self.assertEqual(terminals[0]["message"], "ACP agent failed to start")
        # The configured command line must not leak into the event.
        self.assertNotIn(bad, terminals[0]["message"])

    def test_timeout_yields_single_error(self):
        terminals = self._terminals(self._run("hang", timeout=2))
        self.assertEqual(len(terminals), 1)
        self.assertEqual(terminals[0]["type"], "error")
        self.assertIn("timed out", terminals[0]["message"])

    def test_version_mismatch_names_both_versions(self):
        message = self._terminals(self._run("mismatch"))[0]["message"]
        self.assertIn("offered 2", message)
        self.assertIn("requires 1", message)

    def test_create_elicitation_override_refuses_method(self):
        # The _Client override must fail loudly with method_not_found rather
        # than let the SDK encode the base's None as an empty success. The
        # stub-level cap test only proves the wire refusal (the SDK's unstable
        # route gate also returns -32601 before the handler runs), so exercise
        # the override directly to cover the changed line.
        import asyncio
        import queue as queue_mod
        import acp
        import acp_client
        client = acp_client._Client(queue_mod.Queue())
        with self.assertRaises(acp.RequestError) as ctx:
            asyncio.run(client.create_elicitation(message="need input",
                                                  mode="form"))
        self.assertEqual(ctx.exception.code, -32601)

    def test_tool_call_update_yields_trace_event(self):
        # `_Client.session_update` translates a started tool call into a
        # {"type": "trace"} event; the turn still ends normally.
        events = self._run("trace")
        traces = [e for e in events if e.get("type") == "trace"]
        self.assertEqual([e["text"] for e in traces],
                         ["Running a shell command"])
        self.assertEqual(self._terminals(events)[0]["type"], "done")

    def test_profile_env_overlays_the_full_server_env(self):
        # The child must inherit the whole server environment (a server-only
        # key arrives) while the caller's per-profile env wins on a shared key.
        ENV_SHARED_KEY = "ACP_STUB_KEY"
        ENV_SERVER_KEY = "ACP_STUB_SERVER"
        server_env = {ENV_SHARED_KEY: "server-level",
                      ENV_SERVER_KEY: "server-only"}
        with mock.patch.dict(os.environ, server_env):
            events = self._run("env",
                               env={ENV_SHARED_KEY: "profile-level"})
        text = "".join(e.get("text", "") for e in events
                       if e.get("type") == "text")
        self.assertIn("env key=profile-level", text)
        self.assertIn("server=server-only", text)
        self.assertEqual(self._terminals(events)[0]["type"], "done")

    def test_model_is_negotiated_and_streamed(self):
        # A configured model is applied through the session's model config
        # option after session/new and is what the agent then runs.
        events = self._run("model", model="stub-other")
        text = "".join(e.get("text", "") for e in events
                       if e.get("type") == "text")
        self.assertIn("model=stub-other", text)
        self.assertEqual(self._terminals(events)[0]["type"], "done")

    def test_model_without_a_model_option_is_an_inband_error(self):
        # Images are attached so this also proves a pre-prompt failure keeps
        # its own wording instead of being blamed on the image.
        events = self._run("nomodel", model="stub-other",
                           images=[("image/png", "YWJjZA==")])
        terminals = self._terminals(events)
        self.assertEqual(len(terminals), 1)
        self.assertEqual(terminals[0]["type"], "error")
        self.assertEqual(terminals[0]["message"],
                         "ACP agent does not expose a model option")

    def test_model_rejected_by_the_agent_is_an_inband_error(self):
        # A stale/unaccepted model id must fail the turn, never silently run
        # a different model. Images are attached for the same reason as above.
        events = self._run("modelreject", model="stub-other",
                           images=[("image/png", "YWJjZA==")])
        terminals = self._terminals(events)
        self.assertEqual(len(terminals), 1)
        self.assertEqual(terminals[0]["type"], "error")
        self.assertEqual(terminals[0]["message"],
                         "ACP agent rejected the configured model")


class TestSeedMigration(unittest.TestCase):
    """seed(): legacy data/ migration and template/bootstrap branches.

    These run against a throw-away BASE_DIR so the real project folders are
    never touched. The module constants are patched only for the duration of
    the call and restored by mock.patch.
    """

    def _layout(self):
        base = tempfile.mkdtemp(prefix="nbseed_")
        data = os.path.join(base, "notebook")
        template = os.path.join(base, "template")
        config = os.path.join(base, "config")
        return base, data, template, config

    def test_seed_migrates_legacy_data_and_drops_empty_source(self):
        base, data, template, config = self._layout()
        try:
            os.makedirs(os.path.join(base, "data"))
            with open(os.path.join(base, "data", "old.md"), "w") as f:
                f.write("old")
            os.makedirs(template)
            with mock.patch.object(nb, "BASE_DIR", base), \
                    mock.patch.object(nb, "DATA_DIR", data), \
                    mock.patch.object(nb, "TEMPLATE_DIR", template), \
                    mock.patch.object(nb, "CONFIG_DIR", config), \
                    mock.patch.object(nb, "CONFIG_FILE",
                                      os.path.join(config, "config.json")):
                notes = nb.seed()
            self.assertIn("Migrated data/ -> notebook/ (one-time)", notes)
            self.assertTrue(os.path.isfile(os.path.join(data, "old.md")))
            self.assertFalse(os.path.isdir(os.path.join(base, "data")))
        finally:
            shutil.rmtree(base, ignore_errors=True)

    def test_seed_leaves_non_empty_legacy_dir_alone(self):
        # A move that leaves something behind must not rmdir the source.
        base, data, template, config = self._layout()
        try:
            os.makedirs(os.path.join(base, "data"))
            with open(os.path.join(base, "data", "old.md"), "w") as f:
                f.write("old")
            os.makedirs(template)
            real_copytree = shutil.copytree

            def fake_move(src, dst):
                real_copytree(src, dst)
                with open(os.path.join(src, "leftover"), "w") as f:
                    f.write("stay")

            with mock.patch.object(nb, "BASE_DIR", base), \
                    mock.patch.object(nb, "DATA_DIR", data), \
                    mock.patch.object(nb, "TEMPLATE_DIR", template), \
                    mock.patch.object(nb, "CONFIG_DIR", config), \
                    mock.patch.object(nb, "CONFIG_FILE",
                                      os.path.join(config, "config.json")), \
                    mock.patch.object(nb.shutil, "move", side_effect=fake_move):
                notes = nb.seed()
            self.assertIn("Migrated data/ -> notebook/ (one-time)", notes)
            self.assertTrue(os.path.isdir(os.path.join(base, "data")))
        finally:
            shutil.rmtree(base, ignore_errors=True)

    def test_seed_swallows_rmdir_failure(self):
        base, data, template, config = self._layout()
        try:
            os.makedirs(os.path.join(base, "data"))
            with open(os.path.join(base, "data", "old.md"), "w") as f:
                f.write("old")
            os.makedirs(template)
            real_copytree = shutil.copytree

            def fake_move(src, dst):
                # Copy and leave an EMPTY source so the rmdir path runs.
                real_copytree(src, dst)
                os.remove(os.path.join(src, "old.md"))

            with mock.patch.object(nb, "BASE_DIR", base), \
                    mock.patch.object(nb, "DATA_DIR", data), \
                    mock.patch.object(nb, "TEMPLATE_DIR", template), \
                    mock.patch.object(nb, "CONFIG_DIR", config), \
                    mock.patch.object(nb, "CONFIG_FILE",
                                      os.path.join(config, "config.json")), \
                    mock.patch.object(nb.shutil, "move", side_effect=fake_move), \
                    mock.patch.object(nb.os, "rmdir", side_effect=OSError("busy")):
                notes = nb.seed()
            self.assertIn("Migrated data/ -> notebook/ (one-time)", notes)
            self.assertTrue(os.path.isdir(os.path.join(base, "data")))
        finally:
            shutil.rmtree(base, ignore_errors=True)

    def test_seed_creates_empty_data_dir_without_template(self):
        base, data, template, config = self._layout()
        try:
            with mock.patch.object(nb, "BASE_DIR", base), \
                    mock.patch.object(nb, "DATA_DIR", data), \
                    mock.patch.object(nb, "TEMPLATE_DIR", template), \
                    mock.patch.object(nb, "CONFIG_DIR", config), \
                    mock.patch.object(nb, "CONFIG_FILE",
                                      os.path.join(config, "config.json")):
                notes = nb.seed()
            self.assertEqual(notes, [])
            self.assertTrue(os.path.isdir(data))
            self.assertEqual(os.listdir(data), [])
        finally:
            shutil.rmtree(base, ignore_errors=True)

    def test_seed_is_idempotent_when_config_exists(self):
        # BaseTest's temp dirs are already seeded, so a second run is a no-op.
        self.assertEqual(nb.seed(), [])


class TestBackendHelperBranches(BaseTest):
    """Direct unit coverage for helpers whose error/edge branches the
    request-level suite does not happen to exercise."""

    def test_safe_path_blank_after_strip(self):
        self.assertIsNone(nb.safe_path("   "))
        self.assertIsNone(nb.safe_path(""))
        self.assertIsNone(nb.safe_path(None))
        self.assertIsNone(nb.safe_path(123))

    def test_expect_json_rejects_non_object_body(self):
        # get_json(silent=True) returns a list here; expect_json must reject it
        # with the generic JSON-object error, not a key error.
        r = self.client.post("/api/file", json=[1, 2, 3])
        self.assertEqual(r.status_code, 400)
        self.assertEqual(r.get_json(),
                         {"error": "Expected a JSON object body"})

    def test_build_tree_missing_dir_is_empty(self):
        self.assertEqual(nb.build_tree(os.path.join(nb.DATA_DIR, "nope")), [])

    def test_build_tree_skips_hidden_pycache_non_md_and_nests(self):
        os.makedirs(os.path.join(nb.DATA_DIR, "sub"))
        os.makedirs(os.path.join(nb.DATA_DIR, "__pycache__"))
        for rel in ("sub/b.md", "sub/a.md", "__pycache__/x.md",
                    ".hidden.md", "pic.png", "z.md"):
            with open(os.path.join(nb.DATA_DIR, rel), "w") as f:
                f.write("x")
        tree = nb.build_tree(nb.DATA_DIR)
        names = [e["name"] for e in tree]
        self.assertEqual(names[0], "sub")        # dirs sort first
        for excluded in (".hidden.md", "pic.png", "__pycache__"):
            self.assertNotIn(excluded, names)
        self.assertIn("z.md", names)
        sub = next(e for e in tree if e["name"] == "sub")
        self.assertEqual([e["name"] for e in sub["children"]],
                         ["a.md", "b.md"])

    def test_boot_state_clamps_nan_and_inf_widths(self):
        for bad in (float("nan"), float("inf"), float("-inf"), "wide"):
            with self.subTest(bad=bad):
                state = nb.boot_state({"sidebarWidth": bad,
                                       "auxPanelWidth": bad})
                self.assertEqual(state["side_panel_width"],
                                 nb._DEFAULT_SIDEBAR_WIDTH)
                self.assertEqual(state["aux_panel_width"],
                                 nb._DEFAULT_AUX_WIDTH)

    def test_boot_state_rejects_non_string_or_blank_title(self):
        self.assertEqual(nb.boot_state({"siteTitle": 42})["site_title"],
                         "Notebook")
        self.assertEqual(nb.boot_state({"siteTitle": "   "})["site_title"],
                         "Notebook")

    def test_read_public_config_corrupt_json_is_empty(self):
        with open(nb.CONFIG_FILE, "w", encoding="utf-8") as f:
            f.write("{ not json")
        self.assertEqual(nb._read_public_config(), {})
        # GET /api/config and the SPA shell both degrade to defaults.
        code, data = self.jget("/api/config")
        self.assertEqual(code, 200)
        self.assertEqual(data["workspaceState"], {})
        self.assertEqual(self.client.get("/").status_code, 200)

    def test_chat_url_strips_trailing_v1(self):
        self.assertEqual(nb._chat_url("http://host/v1"),
                         "http://host/v1/chat/completions")
        self.assertEqual(nb._chat_url("http://host/v1/"),
                         "http://host/v1/chat/completions")
        self.assertEqual(nb._chat_url(""), "")

    def test_sse_bytes_joins_chunks(self):
        self.assertEqual(nb._sse_bytes([b"a", b"bc"]), b"abc")

    def test_flatten_acp_prompt_handles_parts_and_unknown_content(self):
        self.assertEqual(
            nb._flatten_acp_prompt([
                {"role": "user",
                 "content": [{"type": "text", "text": "a"},
                             {"type": "image_url", "image_url": {"url": "x"}}]},
                {"role": "assistant", "content": None},
            ]),
            "User: a\n\nAssistant: ")

    def test_public_token_omits_missing_created(self):
        self.assertEqual(nb._public_token({"name": "t", "role": "viewer"}),
                         {"name": "t", "role": "viewer"})

    def test_load_auth_corrupt_json_is_empty(self):
        with open(nb.AUTH_FILE, "w", encoding="utf-8") as f:
            f.write("{ nope")
        self.assertEqual(nb.load_auth(), {})

    def test_has_viewer_password(self):
        with open(nb.AUTH_FILE, "w", encoding="utf-8") as f:
            json.dump({"viewer_password_hash": "hash"}, f)
        self.assertTrue(nb.has_viewer_password())
        with open(nb.AUTH_FILE, "w", encoding="utf-8") as f:
            json.dump({"admin_password_hash": "hash"}, f)
        self.assertFalse(nb.has_viewer_password())

    def test_check_password_rejects_bad_stored_hashes(self):
        self.assertFalse(nb._check_password("pw", None))
        self.assertFalse(nb._check_password("pw", ""))
        self.assertFalse(nb._check_password("pw", 123))
        self.assertFalse(nb._check_password("pw", "not-a-bcrypt-hash"))

    def test_ensure_auth_secret_keeps_existing(self):
        with open(nb.AUTH_FILE, "w", encoding="utf-8") as f:
            json.dump({"secret": "already-here"}, f)
        self.assertEqual(nb.ensure_auth_secret()["secret"], "already-here")

    def test_find_token_rejects_non_hex_and_wrong_secret(self):
        self.assertIsNone(nb._find_token("nbtk_" + "g" * 40))
        import bcrypt as _bcrypt
        good = "nbtk_" + "a" * 10 + "b" * 30
        bad = "nbtk_" + "a" * 10 + "c" * 30
        with open(nb.AUTH_FILE, "w", encoding="utf-8") as f:
            json.dump({"tokens": [{
                "name": "t", "role": "admin", "id": "a" * 10,
                "hash": _bcrypt.hashpw(good.encode(), _bcrypt.gensalt(4)).decode(),
            }]}, f)
        self.assertIsNone(nb._find_token(bad))

    def test_logout_with_auth_off_bypasses_login_required(self):
        r = self.client.post("/api/logout")
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.get_json(), {"ok": True})


class TestEditValidationBranches(BaseTest):
    """Every _EditError validation branch in the patch engine, plus the one
    text-normalisation branch the happy-path edit tests miss."""

    CONTENT = "alpha\nbeta\n"

    def setUp(self):
        super().setUp()
        self.post("/api/file", {"path": "patch.md", "content": self.CONTENT})

    def _content(self):
        return self.jget("/api/file?path=patch.md")[1]["content"]

    def test_bad_edit_payloads_leave_file_untouched(self):
        bad_edits = [
            {"op": "append"},                                    # missing text
            {"op": "append", "text": 1},                         # non-string text
            {"op": "line_delete"},                               # missing start
            {"op": "line_delete", "start": True},                # bool not int
            {"op": "line_delete", "start": 0},                   # lo bound
            {"op": "find_replace", "find": "a", "replace_with": "b",
             "count": -1},                                       # bad count
            {"op": "find_replace", "find": "(", "replace_with": "b",
             "regex": True},                                     # bad regex
            {"op": "find_replace", "find": "", "replace_with": "b"},  # empty find
        ]
        for edit in bad_edits:
            with self.subTest(edit=edit):
                r = self.post("/api/edit",
                              {"path": "patch.md", "edits": [edit]})
                self.assertEqual(r.status_code, 400, r.get_data(as_text=True))
                self.assertEqual(self._content(), self.CONTENT)

    def test_text_to_lines_drops_trailing_empty_part(self):
        # insert text ending in a newline: split() leaves a trailing "".
        r = self.post("/api/edit", {"path": "patch.md", "edits": [
            {"op": "line_insert", "after_line": 0, "text": "top\n"}]})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(self._content(), "top\nalpha\nbeta\n")


class TestConfigAndPasswordErrors(BaseTest):
    """Config write failure and password endpoint validation branches."""

    def test_set_config_write_failure_is_500(self):
        # Make CONFIG_FILE a directory so os.replace(tmp, CONFIG_FILE) fails
        # with a real OSError (no monkeypatching of the write path).
        os.remove(nb.CONFIG_FILE)
        os.mkdir(nb.CONFIG_FILE)
        r = self.post("/api/config", {"theme": "dark"})
        self.assertEqual(r.status_code, 500)
        self.assertIn("Could not write config", r.get_json()["error"])

    def test_set_passwords_missing_field(self):
        r = self.post("/api/auth/passwords", {"admin_password": None})
        self.assertEqual(r.status_code, 400)

    def test_set_passwords_rejects_non_string_current(self):
        r = self.post("/api/auth/passwords", {
            "admin_password": None, "viewer_password": None,
            "admin_current_password": 123})
        self.assertEqual(r.status_code, 400)
        self.assertIn("admin_current_password", r.get_json()["error"])


class TestAuthLoginValidation(BaseTest):
    """Login body validation that sits behind the auth-enabled check."""

    def setUp(self):
        super().setUp()
        nb._login_failures.clear()
        import bcrypt as _bcrypt
        with open(nb.AUTH_FILE, "w", encoding="utf-8") as f:
            json.dump({
                "secret": "test-secret",
                "admin_password_hash": _bcrypt.hashpw(
                    b"admin-pw", _bcrypt.gensalt(4)).decode(),
            }, f)

    def test_login_missing_password_field(self):
        r = self.client.post("/api/login", json={})
        self.assertEqual(r.status_code, 400)
        self.assertIn("Missing required field: password",
                      r.get_json()["error"])


class TestAcpMigration(BaseTest):
    """config/acp.json is folded into config/ai.json once, raw entries kept."""

    def write_legacy(self, obj):
        with open(nb.ACP_LEGACY_FILE, "w", encoding="utf-8") as f:
            json.dump(obj, f)

    def test_a_legacy_file_is_folded_in_and_renamed(self):
        self.write_ai({"servers": [], "default": ""})
        self.write_legacy({"name": "opencode", "agent": "opencode",
                           "cwd": "/notes", "timeout": 30})
        self.assertTrue(nb._migrate_acp_file())
        self.assertEqual(self.read_acp(), [{"name": "opencode",
                                            "agent": "opencode",
                                            "cwd": "/notes", "timeout": 30}])
        self.assertFalse(os.path.isfile(nb.ACP_LEGACY_FILE))
        self.assertTrue(os.path.isfile(nb.ACP_LEGACY_FILE + ".migrated"))
        # The raw entry is stored, not the loader's resolved command: writing
        # that back would add a "command" the next read rejects.
        self.assertNotIn("command", self.read_acp()[0])
        # Idempotent: the legacy file is gone, so nothing is folded twice.
        self.assertFalse(nb._migrate_acp_file())

    def test_both_legacy_shapes_are_folded_in(self):
        for shape, payload in (
                ("profiles", {"profiles": [{"name": "one", "command": "echo"},
                                           {"name": "two", "command": "echo"}]}),
                ("bare", [{"name": "one", "command": "echo"},
                          {"name": "two", "command": "echo"}])):
            with self.subTest(shape=shape):
                self.setUp()
                self.write_legacy(payload)
                self.assertTrue(nb._migrate_acp_file())
                self.assertEqual([e["name"] for e in self.read_acp()],
                                 ["one", "two"])

    def test_names_already_stored_are_not_copied_again(self):
        self.write_ai({"servers": [], "acp": [
            {"name": "opencode", "agent": "opencode", "model": "m"}]})
        self.write_legacy([{"name": "opencode", "agent": "opencode"},
                           {"name": "extra", "agent": "opencode"}])
        self.assertTrue(nb._migrate_acp_file())
        self.assertEqual([e["name"] for e in self.read_acp()],
                         ["opencode", "extra"])
        self.assertEqual(self.read_acp()[0]["model"], "m")

    def test_an_existing_archive_is_not_clobbered(self):
        earlier = nb.ACP_LEGACY_FILE + nb.ACP_LEGACY_SUFFIX
        with open(earlier, "w", encoding="utf-8") as f:
            f.write("{}")
        self.write_legacy({"name": "opencode", "agent": "opencode"})
        self.assertTrue(nb._migrate_acp_file())
        self.assertTrue(os.path.isfile(earlier))
        self.assertTrue(os.path.isfile(earlier + ".1"))

    def test_an_unparseable_ai_json_leaves_the_legacy_file_alone(self):
        with open(nb.AI_FILE, "w", encoding="utf-8") as f:
            f.write("{ not json")
        self.write_legacy({"name": "opencode", "agent": "opencode"})
        self.assertFalse(nb._migrate_acp_file())
        self.assertTrue(os.path.isfile(nb.ACP_LEGACY_FILE))
        with open(nb.AI_FILE, "r", encoding="utf-8") as f:
            self.assertEqual(f.read(), "{ not json")


class TestAcpWrite(BaseTest):
    """POST /api/ai/config: the browser-editable half of the ACP list."""

    def save(self, acp=None, **extra):
        body = {"servers": [], "default": ""}
        if acp is not None:
            body["acp"] = acp
        body.update(extra)
        return self.post("/api/ai/config", body)

    def test_add_edit_and_remove_an_allowlisted_profile(self):
        r = self.save([{"name": "oc", "agent": "opencode",
                        "model": "ollama/x", "default": False}])
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        stored = self.read_acp()[0]
        self.assertEqual(stored, {"name": "oc", "agent": "opencode",
                                  "model": "ollama/x", "default": False})
        # Edit the model: the entry is replaced in place, no duplicates.
        r = self.save([{"name": "oc", "agent": "opencode",
                        "model": "ollama/y"}])
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        self.assertEqual(self.read_acp(),
                         [{"name": "oc", "agent": "opencode",
                           "model": "ollama/y", "default": False}])
        # Removing it from the body removes it from the file.
        r = self.save([])
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        self.assertEqual(self.read_acp(), [])

    def test_a_body_cannot_supply_command_args_env_cwd_or_timeout(self):
        for field, value in (("command", "/bin/sh"), ("args", ["x"]),
                             ("env", {"LD_PRELOAD": "/tmp/x.so"}),
                             ("cwd", "/etc"), ("timeout", 1)):
            with self.subTest(field=field):
                r = self.save([{"name": "oc", "agent": "opencode",
                                field: value}])
                self.assertEqual(r.status_code, 400)
                self.assertIn("may not set " + field, r.get_json()["error"])

    def test_a_profile_needs_a_known_agent(self):
        r = self.save([{"name": "x", "agent": "not-an-agent"}])
        self.assertEqual(r.status_code, 400)
        self.assertIn("not a known agent", r.get_json()["error"])
        r = self.save([{"name": "x"}])
        self.assertEqual(r.status_code, 400)

    def test_a_carried_over_env_stays_on_its_own_entry(self):
        # A hand-edited allowlist entry may carry cwd/env; an edit keeps
        # them, and they never move to an entry the body creates.
        self.write_acp([{"name": "oc", "agent": "opencode",
                         "env": {"AGENT_KEY": "s"}, "cwd": "/work"}])
        r = self.save([{"name": "oc", "agent": "opencode", "model": "m"},
                       {"name": "fresh", "agent": "opencode"}])
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        entries = {e["name"]: e for e in self.read_acp()}
        self.assertEqual(entries["oc"]["env"], {"AGENT_KEY": "s"})
        self.assertEqual(entries["oc"]["cwd"], "/work")
        self.assertNotIn("env", entries["fresh"])
        self.assertNotIn("cwd", entries["fresh"])

    def test_an_unavailable_profile_is_listed_but_not_selectable(self):
        self.write_acp([{"name": "oc", "agent": "opencode"}])
        with mock.patch.object(nb, "_acp_agent_command", return_value=None):
            code, data = self.jget("/api/ai/config")
            self.assertIsNone(data["acp"])
            self.assertEqual([(p["name"], p["available"]) for p in data["acps"]],
                             [("oc", False)])
            self.assertTrue(data["acps"][0]["editable"])
            # It is still listed and still saved back, so uninstalling an
            # agent does not delete the profile on the next save.
            r = self.save([{"name": "oc", "agent": "opencode"}])
            self.assertEqual(r.status_code, 200)
            self.assertEqual(len(self.read_acp()), 1)

    def test_the_default_may_name_an_unavailable_profile(self):
        self.write_acp([{"name": "oc", "agent": "opencode"}])
        r = self.save(default="oc")
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        self.assertEqual(r.get_json()["default"], "oc")
        self.assertEqual(self.read_ai()["default"], "oc")

    def test_editing_acp_requires_loopback_while_auth_is_off(self):
        remote = {"environ_base": {"REMOTE_ADDR": "10.20.30.40"}}
        r = self.client.post("/api/ai/config", json={
            "servers": [], "acp": [{"name": "oc", "agent": "opencode"}]},
            **remote)
        self.assertEqual(r.status_code, 403)
        self.assertEqual(r.get_json()["code"], "loopback_required")
        # A prefs-only save from the same peer is still allowed.
        r = self.client.post("/api/ai/config",
                             json={"servers": [], "default": ""}, **remote)
        self.assertEqual(r.status_code, 200)

    def test_an_entry_with_an_unknown_agent_is_file_owned(self):
        # The browser could not name that agent in a body, so offering an
        # edit would delete the profile on the next save.
        self.write_acp([{"name": "legacy", "agent": "retired-agent",
                         "env": {"KEY": "s"}}])
        code, data = self.jget("/api/ai/config")
        self.assertEqual(code, 200)
        self.assertEqual([(p["name"], p["available"], p["editable"])
                          for p in data["acps"]],
                         [("legacy", False, False)])
        r = self.save([])
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        self.assertEqual(len(self.read_acp()), 1)
        r = self.save([{"name": "legacy", "agent": "opencode"}])
        self.assertEqual(r.status_code, 400)
        self.assertIn("hand-edited", r.get_json()["error"])

    def test_changing_the_agent_drops_its_hand_edited_context(self):
        # A credential provisioned for one binary must not follow the name
        # onto another.
        self.write_acp([{"name": "op", "agent": "opencode",
                         "env": {"ANTHROPIC_API_KEY": "s"}, "cwd": "/w",
                         "timeout": 12}])
        r = self.save([{"name": "op", "agent": "codex", "model": ""}])
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        stored = self.read_acp()[0]
        self.assertEqual(stored["agent"], "codex")
        for gone in ("env", "cwd", "timeout"):
            self.assertNotIn(gone, stored)

    def test_the_profile_default_flag_survives_a_save_that_omits_it(self):
        self.write_acp([{"name": "oc", "agent": "opencode", "default": True}])
        r = self.save([{"name": "oc", "agent": "opencode", "model": "m"}])
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        self.assertTrue(self.read_acp()[0]["default"])
        r = self.save([{"name": "oc", "agent": "opencode", "default": False}])
        self.assertEqual(r.status_code, 200)
        self.assertFalse(self.read_acp()[0]["default"])

    def test_a_duplicate_hand_owned_name_is_never_taken_over(self):
        # A hand-edited file may repeat a name. A body naming it must be
        # refused even when the first entry of that name is browser-owned,
        # or the preserve loop would drop the other one silently.
        self.write_legacy_free_stored = None
        self.write_acp([{"name": "x", "agent": "opencode"},
                        {"name": "x", "command": "/bin/echo"}])
        r = self.save([{"name": "x", "agent": "opencode"}])
        self.assertEqual(r.status_code, 400)
        self.assertIn("hand-edited", r.get_json()["error"])
        self.assertEqual(len(self.read_acp()), 2)

    def test_the_list_is_bounded(self):
        entries = [{"name": "p%d" % i, "agent": "opencode"}
                   for i in range(nb.ACP_MAX_PROFILES + 1)]
        r = self.save(entries)
        self.assertEqual(r.status_code, 400)
        self.assertIn(str(nb.ACP_MAX_PROFILES), r.get_json()["error"])

    def test_a_name_that_collides_with_a_server_stays_file_owned(self):
        # The route refuses a body that reuses a server name, so the row must
        # not be offered as editable -- otherwise every save would 400.
        self.write_ai({"servers": [{"name": "shared", "base_url": "http://x",
                                    "api_key": "", "model": ""}],
                       "default": "shared",
                       "acp": [{"name": "shared", "agent": "opencode"}]})
        code, data = self.jget("/api/ai/config")
        self.assertEqual(code, 200)
        self.assertEqual([(p["name"], p["editable"]) for p in data["acps"]],
                         [("shared", False)])
        # A save that keeps the server (and omits "acp") leaves the profile
        # alone; it is only deletable by dropping the server name first.
        r = self.post("/api/ai/config", {
            "servers": [{"name": "shared", "baseUrl": "http://x",
                         "model": ""}],
            "default": "shared"})
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        self.assertEqual(len(self.read_acp()), 1)
        # The dead entry disappears as soon as a save carries the ACP list;
        # a hand-owned collision is refused instead, because nothing can drop
        # it automatically.
        r = self.save([])
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        self.assertEqual(self.read_acp(), [])
        self.write_acp([{"name": "shared", "command": "/bin/echo"}])
        r = self.post("/api/ai/config", {
            "servers": [{"name": "shared", "baseUrl": "http://x"}],
            "default": "shared"})
        self.assertEqual(r.status_code, 400)
        self.assertIn("hand-edited ACP profile", r.get_json()["error"])

    def test_an_empty_forwarding_header_still_marks_a_proxy(self):
        r = self.client.post(
            "/api/ai/config",
            json={"servers": [], "acp": [{"name": "oc", "agent": "opencode"}]},
            headers={"X-Forwarded-For": ""})
        self.assertEqual(r.status_code, 403)
        self.assertEqual(r.get_json()["code"], "loopback_required")

    def test_the_view_never_carries_command_or_env(self):
        self.write_acp([{"name": "oc", "agent": "opencode",
                         "env": {"SECRET": "s"}, "cwd": "/w", "timeout": 9,
                         "command": ""}])
        code, data = self.jget("/api/ai/config")
        self.assertEqual(code, 200)
        for profile in data["acps"]:
            self.assertEqual(set(profile),
                             {"name", "model", "hasModel", "agent", "default",
                              "available", "editable"})


class TestAcpConfigBranches(BaseTest):
    """load_acp_config() defaults for args/cwd/env that the malformed-file
    table does not cover."""

    def _write(self, obj):
        self.write_acp(obj)

    def test_args_none_and_cwd_none_default(self):
        self._write({"name": "x", "command": "/bin/true",
                     "args": None, "cwd": None})
        cfg = nb.load_acp_config()
        self.assertEqual(cfg["args"], [])
        self.assertEqual(cfg["cwd"], "")

    def test_env_must_be_an_object(self):
        self._write({"name": "x", "command": "/bin/true", "env": ["A", "b"]})
        self.assertEqual(nb.load_acp_config(), {})


class TestAiConfigErrorPaths(BaseTest):
    """POST /api/ai/config validation table, save failure, and masked-view
    filtering."""

    def _post(self, body):
        return self.post("/api/ai/config", body)

    def test_sanitize_server_rejects_bad_fields(self):
        bad_servers = [
            {"name": 123, "baseUrl": "http://x"},
            {"name": "", "baseUrl": "http://x"},
            {"name": "x" * 61, "baseUrl": "http://x"},
            {"name": "ok", "baseUrl": 123},
            {"name": "ok", "baseUrl": ""},
            {"name": "ok", "baseUrl": "http://" + "a" * 300},
            {"name": "ok", "baseUrl": "http://x", "apiKey": 123},
            {"name": "ok", "baseUrl": "http://x", "apiKey": "k" * 501},
            {"name": "ok", "baseUrl": "http://x", "model": 123},
            {"name": "ok", "baseUrl": "http://x", "replaceSecret": True,
             "replaceSecretFor": "ghost"},
        ]
        for server in bad_servers[:-1]:
            with self.subTest(server=server):
                r = self._post({"servers": [server]})
                self.assertEqual(r.status_code, 400,
                                 r.get_data(as_text=True))
        # The last one is valid (blank key, no stored match -> empty key).
        r = self._post({"servers": [bad_servers[-1]]})
        self.assertEqual(r.status_code, 200)
        self.assertFalse(r.get_json()["servers"][0]["hasKey"])

    def test_null_optional_fields_default(self):
        r = self._post({"servers": [{
            "name": "ok", "baseUrl": "http://x", "apiKey": None,
            "model": None}]})
        self.assertEqual(r.status_code, 200)
        body = r.get_json()["servers"][0]
        self.assertFalse(body["hasKey"])
        self.assertEqual(body["model"], "")

    def test_top_level_validation_errors(self):
        cases = [
            ({}, "servers"),                                   # missing
            ({"servers": "nope"}, "servers must be a list"),
            ({"servers": [], "default": 1}, "default must be a string"),
            ({"servers": [], "customPrompt": 1},
             "customPrompt must be a string"),
            ({"servers": [], "searxngUrl": 1},
             "searxngUrl must be a string"),
            ({"servers": [], "searxngUrl": "http://" + "a" * 300},
             "searxngUrl is longer than 300 chars"),
        ]
        for body, marker in cases:
            with self.subTest(body=body):
                r = self._post(body)
                self.assertEqual(r.status_code, 400)
                self.assertIn(marker, r.get_json()["error"])

    def test_save_failure_is_500(self):
        with mock.patch.object(nb, "save_ai_config",
                               side_effect=OSError("disk full")):
            r = self._post({"servers": [], "default": ""})
        self.assertEqual(r.status_code, 500)
        self.assertIn("Could not write AI config", r.get_json()["error"])

    def test_public_config_skips_non_object_servers(self):
        with open(nb.AI_FILE, "w", encoding="utf-8") as f:
            json.dump({"servers": [
                {"name": "ok", "base_url": "http://x", "api_key": "k",
                 "model": "m"},
                "junk",
                42,
            ], "default": "ok"}, f)
        code, data = self.jget("/api/ai/config")
        self.assertEqual(code, 200)
        self.assertEqual([s["name"] for s in data["servers"]], ["ok"])

    def test_replace_secret_scans_all_stored_servers(self):
        # Stored list has a non-matching dict and a non-object; both continue
        # the scan, ending with an empty key (not an error).
        with open(nb.AI_FILE, "w", encoding="utf-8") as f:
            json.dump({"servers": [{"name": "other", "api_key": "k"},
                                   "junk"]}, f)
        r = self._post({"servers": [{
            "name": "new", "baseUrl": "http://x", "apiKey": "",
            "replaceSecret": True, "replaceSecretFor": "ghost"}]})
        self.assertEqual(r.status_code, 200)
        self.assertFalse(r.get_json()["servers"][0]["hasKey"])


def _http_error(code=500):
    return nb.urllib.error.HTTPError("http://stub", code, "boom", {},
                                     io.BytesIO(b"boom"))


class _FakeHttpResponse:
    """Minimal urlopen() context manager for stubbing upstream replies."""

    def __init__(self, body=b"", content_type="application/json", status=200):
        self._body = body
        self.headers = {"Content-Type": content_type}
        self.status = status

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def read(self, amt=None):
        if amt is None or amt < 0:
            chunk, self._body = self._body, b""
        else:
            chunk, self._body = self._body[:amt], self._body[amt:]
        return chunk


class TestAiUpstreamErrorPaths(BaseTest):
    """Failure paths in probe / fetch / search / chat that the loopback
    happy-path stubs do not reach."""

    def test_probe_missing_and_empty_base_url(self):
        self.assertEqual(self.client.get("/api/ai/probe").status_code, 400)
        with open(nb.AI_FILE, "w", encoding="utf-8") as f:
            json.dump({"servers": [{"name": "nobase", "base_url": ""}],
                       "default": "nobase"}, f)
        r = self.client.get("/api/ai/probe?server=nobase")
        self.assertEqual(r.status_code, 400)

    def test_probe_http_error_counts_as_reachable(self):
        self.post("/api/ai/config", {"servers": [{
            "name": "p", "baseUrl": "http://host"}], "default": "p"})
        with mock.patch.object(nb.urllib.request, "urlopen",
                               side_effect=_http_error(500)):
            r = self.client.get("/api/ai/probe?server=p")
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.get_json(), {"ok": True, "status": 500})

    def test_fetch_long_url_and_connection_error(self):
        r = self.post("/api/ai/fetch", {"url": "http://" + "a" * 2000})
        self.assertEqual(r.status_code, 400)
        r = self.post("/api/ai/fetch", {"url": "http://127.0.0.1:1/x"})
        self.assertEqual(r.status_code, 502)

    def test_search_long_query_and_http_error(self):
        self.post("/api/ai/config", {"servers": [], "default": "",
                                     "searxngUrl": "http://stub"})
        r = self.post("/api/ai/search", {"q": "q" * 501})
        self.assertEqual(r.status_code, 400)
        with mock.patch.object(nb.urllib.request, "urlopen",
                               side_effect=_http_error(500)):
            r = self.post("/api/ai/search", {"q": "x"})
        self.assertEqual(r.status_code, 502)

    def test_search_connection_error(self):
        self.post("/api/ai/config", {"servers": [], "default": "",
                                     "searxngUrl": "http://127.0.0.1:1"})
        # Pin the fallback to a refused port too, so this stays a 502 and
        # never reaches the live network.
        with mock.patch.object(nb, "AI_FALLBACK_SEARCH_URL",
                               "http://127.0.0.1:1/results"):
            r = self.post("/api/ai/search", {"q": "x"})
        self.assertEqual(r.status_code, 502)

    def test_search_non_json_and_mixed_results(self):
        self.post("/api/ai/config", {"servers": [], "default": "",
                                     "searxngUrl": "http://stub"})
        def searxng_not_json(req, *args, **kwargs):
            if getattr(req, "full_url", str(req)).startswith("http://stub/"):
                return _FakeHttpResponse(b"not json")
            # The fallback is unreachable too, so the route must 502 rather
            # than reach the live network.
            raise nb.urllib.error.URLError("fallback unreachable")
        with mock.patch.object(nb.urllib.request, "urlopen",
                               side_effect=searxng_not_json):
            r = self.post("/api/ai/search", {"q": "x"})
        self.assertEqual(r.status_code, 502)
        mixed = json.dumps({"results": [
            {"title": "a", "url": "u1", "content": "s1"},
            "junk",
            {"title": "b", "url": "u2", "content": "s2"},
        ]}).encode()
        with mock.patch.object(nb.urllib.request, "urlopen",
                               return_value=_FakeHttpResponse(mixed)):
            r = self.post("/api/ai/search", {"q": "x"})
        self.assertEqual(r.status_code, 200)
        self.assertEqual([x["title"] for x in r.get_json()["results"]],
                         ["a", "b"])

    def test_chat_non_object_body_and_empty_base_url(self):
        r = self.client.post("/api/ai/chat", json=[])
        self.assertEqual(r.status_code, 400)
        with open(nb.AI_FILE, "w", encoding="utf-8") as f:
            json.dump({"servers": [{"name": "nobase", "base_url": ""}],
                       "default": "nobase"}, f)
        r = self.client.post("/api/ai/chat", json={
            "server": "nobase",
            "messages": [{"role": "user", "content": "hi"}]})
        self.assertEqual(r.status_code, 400)

    def test_chat_connection_failure_is_sse_error(self):
        with open(nb.AI_FILE, "w", encoding="utf-8") as f:
            json.dump({"servers": [{
                "name": "dead", "base_url": "http://127.0.0.1:1"}],
                "default": "dead"}, f)
        r = self.client.post("/api/ai/chat", json={
            "server": "dead",
            "messages": [{"role": "user", "content": "hi"}]})
        self.assertEqual(r.status_code, 200)
        body = r.get_data(as_text=True)
        self.assertIn("event: error", body)
        self.assertIn('"status": 0', body)


class TestAcpChatErrorPaths(BaseTest):
    """Validation and disconnect paths in the ACP SSE branch."""

    NAME = "acp"

    def setUp(self):
        super().setUp()
        self.write_acp({"name": self.NAME, "command": sys.executable,
                        "args": ["-c", "raise SystemExit(0)"],
                        "timeout": 5})

    def _chat(self, body):
        return self.client.post("/api/ai/chat", json=body)

    def test_invalid_messages_are_rejected(self):
        r = self._chat({"server": self.NAME, "messages": "nope"})
        self.assertEqual(r.status_code, 400)

    def test_oversize_prompt_is_rejected(self):
        with mock.patch.object(nb, "ACP_MAX_PROMPT_BYTES", 20):
            r = self._chat({"server": self.NAME, "messages": [
                {"role": "user", "content": "x" * 100}]})
        self.assertEqual(r.status_code, 400)
        self.assertIn("ACP prompt exceeds", r.get_json()["error"])

    def test_context_preamble_degrades_on_corrupt_config(self):
        with open(nb.CONFIG_FILE, "w", encoding="utf-8") as f:
            f.write("{ nope")
        self.assertEqual(nb._acp_context_preamble(), nb.ACP_CONTEXT_PREAMBLE)

    def test_client_disconnect_closes_pump_generator(self):
        # Drive the SSE pump one frame, then close it. That delivers
        # GeneratorExit to the yield and must re-raise (cancelling the turn),
        # not escape as a traceback.
        import acp_client

        def fake_run_turn(*args, **kwargs):
            yield {"type": "text", "text": "hi"}
            yield {"type": "ping"}

        with mock.patch.object(acp_client, "run_turn", fake_run_turn):
            r = self.client.post("/api/ai/chat", json={
                "server": self.NAME,
                "messages": [{"role": "user", "content": "hi"}]},
                buffered=False)
            self.assertEqual(r.status_code, 200)
            iterator = r.response
            try:
                first = next(iterator)
                if isinstance(first, bytes):
                    first = first.decode()
                self.assertIn('"content":"hi"', first)
            finally:
                iterator.close()

    def test_empty_event_stream_closes_cleanly(self):
        import acp_client

        def empty_run_turn(*args, **kwargs):
            return
            yield  # unreachable; marks the function as a generator

        with mock.patch.object(acp_client, "run_turn", empty_run_turn):
            r = self.client.post("/api/ai/chat", json={
                "server": self.NAME,
                "messages": [{"role": "user", "content": "hi"}]},
                buffered=False)
            self.assertEqual(r.status_code, 200)
            self.assertEqual(list(r.response), [])


class TestRouteErrorPaths(BaseTest):
    """OSError / bad-input branches in the file, ls, search and graph routes."""

    def test_ls_listdir_failure_is_500(self):
        with mock.patch.object(nb.os, "listdir", side_effect=OSError("denied")):
            r = self.client.get("/api/ls")
        self.assertEqual(r.status_code, 500)

    def test_ls_skips_entries_that_vanish_before_stat(self):
        os.symlink(os.path.join(nb.DATA_DIR, "gone"),
                   os.path.join(nb.DATA_DIR, "broken-link"))
        r = self.client.get("/api/ls")
        self.assertEqual(r.status_code, 200)
        names = [e["name"] for e in r.get_json()["entries"]]
        self.assertNotIn("broken-link", names)

    def test_file_get_stat_failure_and_read_failure(self):
        self.post("/api/file", {"path": "a.md", "content": "hi"})
        with mock.patch.object(nb.os.path, "getmtime",
                               side_effect=OSError("denied")):
            r = self.client.get("/api/file?path=a.md")
        self.assertEqual(r.status_code, 500)
        with mock.patch("builtins.open", side_effect=OSError("denied")):
            r = self.client.get("/api/file?path=a.md")
        self.assertEqual(r.status_code, 500)

    def test_file_get_ignores_bad_if_modified_since(self):
        self.post("/api/file", {"path": "a.md", "content": "hi"})
        r = self.client.get("/api/file?path=a.md&ifModifiedSince=nope")
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.get_json()["content"], "hi")

    def test_file_save_rejects_non_string_and_write_failure(self):
        r = self.post("/api/file", {"path": "a.md", "content": 1})
        self.assertEqual(r.status_code, 400)
        with mock.patch.object(nb, "atomic_write", side_effect=OSError("full")):
            r = self.post("/api/file", {"path": "a.md", "content": "x"})
        self.assertEqual(r.status_code, 500)

    def test_append_missing_field_and_open_failure(self):
        r = self.post("/api/file/append", {"path": "a.md"})
        self.assertEqual(r.status_code, 400)
        self.post("/api/file", {"path": "a.md", "content": "x"})
        with mock.patch.object(nb.os, "open", side_effect=OSError("denied")):
            r = self.post("/api/file/append",
                          {"path": "a.md", "content": "more"})
        self.assertEqual(r.status_code, 500)

    def test_edit_read_and_write_failures(self):
        self.post("/api/file", {"path": "a.md", "content": "one\n"})
        body = {"path": "a.md", "edits": [{"op": "append", "text": "two"}]}
        with mock.patch("builtins.open", side_effect=OSError("denied")):
            r = self.post("/api/edit", body)
        self.assertEqual(r.status_code, 500)
        with mock.patch.object(nb, "atomic_write", side_effect=OSError("full")):
            r = self.post("/api/edit", body)
        self.assertEqual(r.status_code, 500)

    def test_create_missing_field_non_string_content_and_failure(self):
        r = self.post("/api/create", {"path": "x"})
        self.assertEqual(r.status_code, 400)
        r = self.post("/api/create", {"path": "x", "type": "file",
                                      "content": 1})
        self.assertEqual(r.status_code, 400)
        with mock.patch.object(nb.os, "makedirs",
                               side_effect=OSError("denied")):
            r = self.post("/api/create", {"path": "d", "type": "dir"})
        self.assertEqual(r.status_code, 500)

    def test_agent_guide_missing_file_is_500(self):
        with mock.patch.object(nb, "AGENT_GUIDE_FILE",
                               os.path.join(nb.CONFIG_DIR, "missing.md")):
            r = self.client.get("/agent.md")
        self.assertEqual(r.status_code, 500)

    def test_search_skips_non_markdown_files(self):
        with open(os.path.join(nb.DATA_DIR, "notes.txt"), "w") as f:
            f.write("zz_needle_zz")
        r = self.client.get("/api/search?q=zz_needle_zz")
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.get_json()["matches"], [])

    def test_search_skips_unreadable_files(self):
        self.post("/api/file", {"path": "a.md", "content": "needle"})
        with mock.patch("builtins.open", side_effect=OSError("denied")):
            r = self.client.get("/api/search?q=needle")
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.get_json()["matches"], [])

    def test_search_mtime_failure_falls_back_to_zero(self):
        self.post("/api/file", {"path": "a.md", "content": "needle"})
        with mock.patch.object(nb.os.path, "getmtime",
                               side_effect=OSError("denied")):
            r = self.client.get("/api/search?q=needle&order=mtime")
        self.assertEqual(r.status_code, 200)
        self.assertEqual(len(r.get_json()["matches"]), 1)

    def test_graph_skips_non_md_and_unresolvable_links(self):
        # Clear the seeded template so only the links under test contribute.
        shutil.rmtree(nb.DATA_DIR)
        os.makedirs(nb.DATA_DIR)
        self.post("/api/file", {"path": "target.md", "content": "target"})
        self.post("/api/file", {"path": "links.md", "content": (
            "[[#frag]]\n"
            "[[/absolute.md]]\n"
            "[out](../../escape.md)\n"
            "[[target]]\n")})
        with open(os.path.join(nb.DATA_DIR, "attachment.txt"), "w") as f:
            f.write("not a note")
        code, data = self.jget("/api/graph")
        self.assertEqual(code, 200)
        ids = {n["id"] for n in data["nodes"]}
        self.assertIn("links.md", ids)
        self.assertIn("target.md", ids)
        self.assertNotIn("attachment.txt", ids)
        self.assertEqual(len(data["edges"]), 1)
        self.assertEqual({data["edges"][0]["source"],
                          data["edges"][0]["target"]},
                         {"links.md", "target.md"})

    def test_graph_unreadable_file_contributes_no_links(self):
        shutil.rmtree(nb.DATA_DIR)
        os.makedirs(nb.DATA_DIR)
        self.post("/api/file", {"path": "a.md", "content": "[[b]]"})
        self.post("/api/file", {"path": "b.md", "content": "b"})
        with mock.patch("builtins.open", side_effect=OSError("denied")):
            r = self.client.get("/api/graph")
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.get_json()["edges"], [])


class TestMoveCopyDeleteErrorPaths(BaseTest):
    """Conflict/race/OSError branches in move, copy and delete."""

    def _file(self, rel, content="x"):
        self.post("/api/file", {"path": rel, "content": content})

    def test_move_missing_field_and_invalid_paths(self):
        r = self.post("/api/move", {"from": "a.md"})
        self.assertEqual(r.status_code, 400)
        self._file("a.md")
        r = self.post("/api/move", {"from": "/etc/passwd", "to": "b.md"})
        self.assertEqual(r.status_code, 400)

    def test_move_overwrite_remove_failure_is_500(self):
        self._file("a.md")
        self._file("b.md")
        with mock.patch.object(nb, "_remove_path", side_effect=OSError("busy")):
            r = self.post("/api/move", {"from": "a.md", "to": "b.md",
                                        "onConflict": "overwrite"})
        self.assertEqual(r.status_code, 500)

    def test_move_lost_race_is_409(self):
        self._file("a.md")
        with mock.patch.object(nb.os, "link",
                               side_effect=FileExistsError("race")):
            r = self.post("/api/move", {"from": "a.md", "to": "b.md"})
        self.assertEqual(r.status_code, 409)

    def test_move_falls_back_to_rename_without_hardlinks(self):
        self._file("a.md", "moved")
        with mock.patch.object(nb.os, "link", side_effect=OSError("no links")):
            r = self.post("/api/move", {"from": "a.md", "to": "b.md"})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(self.jget("/api/file?path=b.md")[1]["content"],
                         "moved")

    def test_move_rename_failure_is_500(self):
        os.makedirs(os.path.join(nb.DATA_DIR, "d1"))
        with mock.patch.object(nb.os, "rename", side_effect=OSError("denied")):
            r = self.post("/api/move", {"from": "d1", "to": "d2"})
        self.assertEqual(r.status_code, 500)

    def test_copy_missing_field_invalid_path_and_missing_source(self):
        r = self.post("/api/copy", {"from": "a.md"})
        self.assertEqual(r.status_code, 400)
        r = self.post("/api/copy", {"from": "/etc/passwd", "to": "b.md"})
        self.assertEqual(r.status_code, 400)
        r = self.post("/api/copy", {"from": "nope.md", "to": "b.md"})
        self.assertEqual(r.status_code, 404)

    def test_copy_overwrite_remove_failure_is_500(self):
        self._file("a.md")
        self._file("b.md")
        with mock.patch.object(nb, "_remove_path", side_effect=OSError("busy")):
            r = self.post("/api/copy", {"from": "a.md", "to": "b.md",
                                        "onConflict": "overwrite"})
        self.assertEqual(r.status_code, 500)

    def test_copy_lost_race_error_and_skip(self):
        self._file("a.md")
        with mock.patch("builtins.open",
                        side_effect=FileExistsError("race")):
            r = self.post("/api/copy", {"from": "a.md", "to": "b.md"})
            self.assertEqual(r.status_code, 409)
            r = self.post("/api/copy", {"from": "a.md", "to": "b.md",
                                        "onConflict": "skip"})
            self.assertEqual(r.status_code, 200)
            self.assertTrue(r.get_json()["skipped"])

    def test_copy_partial_write_cleans_up_and_is_500(self):
        self._file("a.md")
        with mock.patch("builtins.open", side_effect=OSError("full")), \
                mock.patch.object(nb, "_remove_path") as remove:
            r = self.post("/api/copy", {"from": "a.md", "to": "b.md"})
        self.assertEqual(r.status_code, 500)
        remove.assert_called_once()

    def test_delete_missing_field_and_remove_failure(self):
        r = self.post("/api/delete", {})
        self.assertEqual(r.status_code, 400)
        self._file("a.md")
        with mock.patch.object(nb, "_remove_path", side_effect=OSError("busy")):
            r = self.post("/api/delete", {"path": "a.md"})
        self.assertEqual(r.status_code, 500)


class TestAcpClientExtra(unittest.TestCase):
    """Direct unit coverage for acp_client paths the stub-agent tests do not
    hit: callback filtering, permission choice, capability refusals, queue
    overflow, generic failures, and cancellation."""

    STUB = os.path.join(ROOT, "tests", "fixtures", "stub_acp_agent.py")

    def test_session_update_ignores_empty_text_other_kinds_and_bad_titles(self):
        import asyncio
        from types import SimpleNamespace
        import acp_client

        client = acp_client._Client(queue.Queue())

        async def feed(update):
            await client.session_update("s", update)

        # agent_message_chunk with missing/non-string/empty text -> no event.
        for content in (None, SimpleNamespace(text=123),
                        SimpleNamespace(text="")):
            asyncio.run(feed(SimpleNamespace(
                session_update="agent_message_chunk", content=content)))
        # Any other update kind is dropped.
        asyncio.run(feed(SimpleNamespace(session_update="plan")))
        # tool_call without a usable title is dropped.
        for title in (None, "", "   ", 7):
            asyncio.run(feed(SimpleNamespace(
                session_update="tool_call", title=title)))
        self.assertTrue(client.events.empty())

    def test_permission_prefers_allow_once_else_allow_always_else_denies(self):
        import asyncio
        from acp import schema
        import acp_client

        client = acp_client._Client(queue.Queue())
        once = schema.PermissionOption(optionId="once", name="Once",
                                       kind="allow_once")
        always = schema.PermissionOption(optionId="always", name="Always",
                                         kind="allow_always")
        result = asyncio.run(client.request_permission(
            "s", None, [always, once]))
        self.assertEqual(result.outcome.outcome, "selected")
        self.assertEqual(result.outcome.option_id, "once")
        # Only allow_always offered -> use it (covers the elif branch).
        result = asyncio.run(client.request_permission(
            "s", None, [always]))
        self.assertEqual(result.outcome.option_id, "always")
        # A second allow_always is skipped once one is already chosen.
        result = asyncio.run(client.request_permission(
            "s", None, [always, always]))
        self.assertEqual(result.outcome.option_id, "always")
        # No allow option at all -> explicit deny, never a fake success.
        result = asyncio.run(client.request_permission("s", None, []))
        self.assertEqual(result.outcome.outcome, "cancelled")

    def test_all_capability_overrides_refuse_with_method_not_found(self):
        import asyncio
        import acp
        import acp_client

        client = acp_client._Client(queue.Queue())
        calls = [
            (client.read_text_file, ("s", "p")),
            (client.write_text_file, ("s", "p", "c")),
            (client.create_terminal, ("s", "cmd")),
            (client.terminal_output, ("s", "t")),
            (client.release_terminal, ("s", "t")),
            (client.wait_for_terminal_exit, ("s", "t")),
            (client.kill_terminal, ("s", "t")),
            (client.create_elicitation, ("msg", "form")),
        ]
        for fn, args in calls:
            with self.subTest(method=fn.__name__):
                with self.assertRaises(acp.RequestError) as ctx:
                    asyncio.run(fn(*args))
                self.assertEqual(ctx.exception.code, -32601)

    def test_queue_overflow_flips_the_flag(self):
        import acp_client

        events = queue.Queue(maxsize=1)
        events.put_nowait({"type": "text", "text": "fill"})
        client = acp_client._Client(events)
        client._enqueue({"type": "text", "text": "overflow"})
        self.assertTrue(client.overflowed)

    def test_generic_turn_failure_yields_single_error(self):
        import acp_client

        with self.assertLogs("acp_client", level="WARNING"):
            with mock.patch.object(acp_client, "spawn_agent_process",
                                   side_effect=RuntimeError("sdk exploded")):
                events = list(acp_client.run_turn("/bin/true", prompt="hi"))
        terminal = [e for e in events
                    if e.get("type") in ("done", "error")]
        self.assertEqual(len(terminal), 1)
        self.assertEqual(terminal[0]["message"], "ACP turn failed")

    def test_overflowed_client_aborts_before_reading_events(self):
        import acp_client

        class OverflowClient(acp_client._Client):
            def __init__(self, events):
                super().__init__(events)
                self.overflowed = True

        with mock.patch.object(acp_client, "_Client", OverflowClient):
            events = list(acp_client.run_turn("/nonexistent", prompt="hi"))
        self.assertEqual(len(events), 1)
        self.assertEqual(events[0]["type"], "error")
        self.assertIn("overflowed", events[0]["message"])

    def test_turn_finishing_without_terminal_event_reports_error(self):
        import acp_client

        async def silent_drive(*args, **kwargs):
            return None

        with mock.patch.object(acp_client, "_drive", silent_drive):
            events = list(acp_client.run_turn("/nonexistent", prompt="hi"))
        self.assertEqual(len(events), 1)
        self.assertEqual(events[0]["type"], "error")
        self.assertIn("without a result", events[0]["message"])

    def test_generator_close_cancels_the_turn(self):
        import acp_client

        gen = acp_client.run_turn(
            sys.executable,
            args=[self.STUB, "--mode", "hang"],
            cwd=tempfile.gettempdir(), prompt="hi", timeout=15,
            keepalive=True)
        try:
            next(gen)              # waits one poll interval for a ping
        finally:
            gen.close()
        # Give the cancellation a moment to unwind the event loop task.
        time.sleep(0.3)


class TestCliUnit(unittest.TestCase):
    """parse_args / reachable_urls / _lan_ipv4_addresses, without running
    a server."""

    def test_parse_args_flags_and_unset_defaults(self):
        # Unset flags stay None: that is what lets config/server.json fill
        # them and what lets --no-debug beat a "debug": true in the file.
        args = nb.parse_args([])
        self.assertIsNone(args.host)
        self.assertIsNone(args.port)
        self.assertIsNone(args.debug)
        args = nb.parse_args(["--host", "127.0.0.1", "--port", "8080",
                              "--debug"])
        self.assertEqual((args.host, args.port, args.debug),
                         ("127.0.0.1", 8080, True))
        self.assertFalse(nb.parse_args(["--no-debug"]).debug)

    def test_startup_precedence_cli_then_file_then_default(self):
        self.assertEqual(nb.resolve_startup(nb.parse_args([]), {}),
                         (nb.DEFAULT_HOST, nb.DEFAULT_PORT,
                          nb.DEFAULT_DEBUG))
        stored = {"host": "10.0.0.5", "port": 8080, "debug": True}
        self.assertEqual(nb.resolve_startup(nb.parse_args([]), stored),
                         ("10.0.0.5", 8080, True))
        args = nb.parse_args(["--host", "127.0.0.1", "--port", "9000",
                              "--no-debug"])
        self.assertEqual(nb.resolve_startup(args, stored),
                         ("127.0.0.1", 9000, False))

    def test_load_server_config_partial_and_missing(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "server.json")
            self.assertEqual(nb.load_server_config(path), {})
            with open(path, "w", encoding="utf-8") as f:
                json.dump({"port": 8080, "unknown": "ignored"}, f)
            self.assertEqual(nb.load_server_config(path), {"port": 8080})

    def test_load_server_config_rejects_bad_values(self):
        bad_bodies = [
            {"host": ""},
            {"host": 7},
            {"port": "8080"},
            {"port": True},
            {"port": 0},
            {"port": nb.SERVER_PORT_MAX + 1},
            {"debug": "yes"},
            [],
        ]
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "server.json")
            for body in bad_bodies:
                with open(path, "w", encoding="utf-8") as f:
                    json.dump(body, f)
                with self.assertRaises(ValueError, msg=repr(body)):
                    nb.load_server_config(path)
            with open(path, "w", encoding="utf-8") as f:
                f.write("{not json")
            with self.assertRaises(ValueError):
                nb.load_server_config(path)

    def test_parse_args_accepts_port_bounds(self):
        self.assertEqual(nb.parse_args(["-p", str(nb.SERVER_PORT_MIN)]).port,
                         nb.SERVER_PORT_MIN)
        self.assertEqual(nb.parse_args(["-p", str(nb.SERVER_PORT_MAX)]).port,
                         nb.SERVER_PORT_MAX)

    def test_parse_args_refuses_out_of_range_ports(self):
        # The flag obeys the same bounds as the file, so a bad value is a
        # usage error (exit 2) instead of a bind traceback or port 0.
        for text in ("0", str(nb.SERVER_PORT_MAX + 1), "not-a-port"):
            with self.subTest(port=text):
                with contextlib.redirect_stderr(io.StringIO()):
                    with self.assertRaises(SystemExit) as caught:
                        nb.parse_args(["-p", text])
                self.assertEqual(caught.exception.code, 2)

    # --- the copyable examples in config.template/ -----------------------
    EXAMPLES = os.path.join(ROOT, "config.template")

    def test_server_example_loads_and_ignores_its_doc_keys(self):
        # The example documents itself inside _comment/_fields; the loader
        # must take the values and ignore the prose, so a copy works as-is.
        cfg = nb.load_server_config(
            os.path.join(self.EXAMPLES, "server.json.example"))
        self.assertEqual(cfg, {"host": "0.0.0.0", "port": 5000,
                               "debug": False})

    def test_reachable_urls_adds_localhost_and_lan_ips(self):
        with mock.patch.object(nb, "_lan_ipv4_addresses",
                               return_value=["192.168.1.10", "127.0.0.1",
                                             "0.0.0.0"]):
            urls = nb.reachable_urls("0.0.0.0", 5000)
        self.assertEqual(urls, ["http://0.0.0.0:5000",
                                "http://localhost:5000",
                                "http://192.168.1.10:5000"])
        with mock.patch.object(nb, "_lan_ipv4_addresses", return_value=[]):
            self.assertEqual(nb.reachable_urls("localhost", 5000),
                             ["http://localhost:5000"])

    def test_lan_ipv4_addresses_uses_hostname_and_dedupes(self):
        with mock.patch.object(nb.socket, "gethostbyname_ex",
                               return_value=("h", [], [
                                   "192.168.1.5", "127.0.0.1",
                                   "192.168.1.5", ""])):
            self.assertEqual(nb._lan_ipv4_addresses(), ["192.168.1.5"])

    def test_lan_ipv4_addresses_falls_back_to_udp_socket(self):
        class FakeSocket:
            def __enter__(self):
                return self

            def __exit__(self, *exc):
                return False

            def connect(self, addr):
                pass

            def getsockname(self):
                return ("10.0.0.7", 1234)

        with mock.patch.object(nb.socket, "gethostbyname_ex",
                               side_effect=socket.gaierror), \
                mock.patch.object(nb.socket, "socket", return_value=FakeSocket()):
            self.assertEqual(nb._lan_ipv4_addresses(), ["10.0.0.7"])

    def test_lan_ipv4_addresses_swallows_socket_errors(self):
        class BrokenSocket:
            def __enter__(self):
                return self

            def __exit__(self, *exc):
                return False

            def connect(self, addr):
                raise OSError("no route")

        with mock.patch.object(nb.socket, "gethostbyname_ex",
                               side_effect=socket.gaierror), \
                mock.patch.object(nb.socket, "socket",
                                  return_value=BrokenSocket()):
            self.assertEqual(nb._lan_ipv4_addresses(), [])


class TestMainEntrypoint(unittest.TestCase):
    """Execute app.py's __main__ block with Flask.run stubbed out.

    This is the only way to cover the entrypoint print/URL logic without
    starting a real server. DNS is stubbed so nothing leaves the host.
    """

    def test_main_block_prints_and_runs(self):
        original_argv = sys.argv
        try:
            sys.argv = ["app.py", "--host", "0.0.0.0", "--port", "5123",
                        "--debug"]
            with mock.patch("flask.Flask.run") as run, \
                    mock.patch.object(nb.socket, "gethostbyname_ex",
                                      return_value=("host", [],
                                                    ["192.168.1.9"])):
                # First run: data dir exists -> seed_notes is empty.
                buf = io.StringIO()
                with contextlib.redirect_stdout(buf):
                    runpy.run_path(os.path.join(ROOT, "app.py"),
                                   run_name="__main__")
                self.assertIn("Markdown notebook server",
                              buf.getvalue())
                self.assertTrue(run.called)
                # Second run: missing data dir -> seed() reports the
                # template copy, covering the non-empty-notes loop.
                shutil.rmtree(nb.DATA_DIR, ignore_errors=True)
                buf = io.StringIO()
                with contextlib.redirect_stdout(buf):
                    runpy.run_path(os.path.join(ROOT, "app.py"),
                                   run_name="__main__")
                self.assertIn("Created notebook/", buf.getvalue())
                self.assertIn("WARNING:", buf.getvalue())
                # Third run: loopback/no-debug -> the warning branch is false.
                sys.argv = ["app.py", "--host", "127.0.0.1",
                            "--port", "5123"]
                buf = io.StringIO()
                with contextlib.redirect_stdout(buf):
                    runpy.run_path(os.path.join(ROOT, "app.py"),
                                   run_name="__main__")
                self.assertNotIn("WARNING:", buf.getvalue())
        finally:
            sys.argv = original_argv


# --------------------------------------------------------------------------- #
# Multi-workspace support
#
# A workspace is a named, server-owned notebook root. The registry lives in
# config/workspaces.json; the request's root is chosen by the
# X-Notebook-Workspace header, then session["workspace"], then the default.
# These classes cover the registry store, validation, permissions, resolution,
# data isolation, the path guards under a non-default root, the config
# migration/merge rules, and the cache headers.
# --------------------------------------------------------------------------- #
class WorkspaceTestBase(BaseTest):
    """Throw-away root folders and registry/config fixtures."""

    # The twelve gated data routes: an unknown workspace id is a 404 here,
    # but only once the route's auth gate has passed. Bodies are dummies --
    # the unknown-id check runs before any body validation.
    DATA_ROUTE_CALLS = (
        ("get", "/api/tree", None),
        ("get", "/api/ls", None),
        ("get", "/api/file?path=Welcome.md", None),
        ("post", "/api/file", {"path": "x.md", "content": "x"}),
        ("post", "/api/file/append", {"path": "x.md", "content": "x"}),
        ("post", "/api/edit", {"path": "x.md", "edits": [{"op": "append",
                                                          "text": "x"}]}),
        ("post", "/api/create", {"path": "x.md"}),
        ("post", "/api/move", {"from": "a.md", "to": "b.md"}),
        ("post", "/api/copy", {"from": "a.md", "to": "b.md"}),
        ("post", "/api/delete", {"path": "a.md"}),
        ("get", "/api/search?q=x", None),
        ("get", "/api/graph", None),
        ("get", "/api/todos", None),
        ("post", "/api/todos/state", {"path": "x.md", "line": 1,
                                      "text": "x", "expectState": "todo",
                                      "state": "done"}),
    )
    # Routes that serve shell/auth/registry-level data: an unknown workspace
    # id must NOT 404 here, or a tab whose workspace was removed would be
    # locked out of the very calls that let it recover.
    NON_DATA_ROUTE_CALLS = (
        ("get", "/api/config", None),
        ("get", "/api/info", None),
        ("get", "/api/workspaces", None),
        ("post", "/api/workspaces/active", {"id": nb.WORKSPACE_DEFAULT_ID}),
        ("post", "/api/login", {"password": "not-the-password"}),
        ("get", "/api/ai/config", None),
    )
    # Routes that answer any caller regardless of role, so the header can
    # never change the status code.
    PUBLIC_ROUTE_CALLS = (
        ("get", "/", None),
        ("get", "/api/auth", None),
    )

    def setUp(self):
        super().setUp()
        self._roots = []

    def tearDown(self):
        for root in self._roots:
            shutil.rmtree(root, ignore_errors=True)
        super().tearDown()

    def make_root(self, suffix="ws"):
        root = tempfile.mkdtemp(prefix="nbws_%s_" % suffix)
        self._roots.append(root)
        return root

    def register(self, name, path):
        """POST a workspace and return its public dict."""
        r = self.post("/api/workspaces", {"name": name, "path": path})
        self.assertEqual(r.status_code, 201, r.get_data(as_text=True))
        return r.get_json()["workspace"]

    def write_registry(self, items):
        nb.save_workspaces(items)

    def read_registry(self):
        with open(nb.WORKSPACES_FILE, "r", encoding="utf-8") as f:
            return json.load(f)

    def write_config(self, cfg):
        with open(nb.CONFIG_FILE, "w", encoding="utf-8") as f:
            json.dump(cfg, f)

    def read_config_file(self):
        with open(nb.CONFIG_FILE, "r", encoding="utf-8") as f:
            return json.load(f)

    def write_state(self, states=None, revs=None):
        """Write config/state.json directly, bypassing the API."""
        with open(nb.STATE_FILE, "w", encoding="utf-8") as f:
            json.dump({"version": nb.STATE_VERSION,
                       "states": states or {}, "revs": revs or {}}, f)

    def read_state_file(self):
        """Parsed config/state.json; {} when the file does not exist yet."""
        try:
            with open(nb.STATE_FILE, "r", encoding="utf-8") as f:
                return json.load(f)
        except FileNotFoundError:
            return {}

    def stored_states(self):
        return self.read_state_file().get("states") or {}

    def stored_revs(self):
        return self.read_state_file().get("revs") or {}

    def run_startup_maintenance(self):
        """The startup sequence app.py runs at import: fold, quarantine, split."""
        nb._migrate_config_at_startup()
        nb._quarantine_bad_state_file()
        nb._migrate_state_out_of_config()

    def set_session_workspace(self, wid):
        with self.client.session_transaction() as sess:
            sess["workspace"] = wid

    def session_workspace(self):
        with self.client.session_transaction() as sess:
            return sess.get("workspace")

    @staticmethod
    def file_stamp(path):
        """(contents, mtime_ns) of a server-owned file.

        Comparing the pair proves a request did not write the file even
        when it would have rewritten identical contents.
        """
        stat = os.stat(path)
        with open(path, "r", encoding="utf-8") as f:
            return f.read(), stat.st_mtime_ns

    def call(self, client, method, url, body=None, headers=None):
        """Issue a request from a (method, url, body) table entry."""
        return client.open(url, method=method, json=body,
                           headers=headers or {})

    def enable_auth(self, password="ws-test-admin-pw"):
        """Turn the auth layer on with one admin password; return it."""
        import bcrypt as _bcrypt
        nb._login_failures.clear()
        with open(nb.AUTH_FILE, "w", encoding="utf-8") as f:
            json.dump({
                "secret": "workspace-test-secret-not-used-for-signing",
                "admin_password_hash": _bcrypt.hashpw(
                    password.encode("utf-8"), _bcrypt.gensalt(4)
                ).decode(),
            }, f)
        return password

    @staticmethod
    def tree_names(response):
        """Flatten a /tree payload into a list of relative paths."""
        out = []

        def walk(nodes, prefix):
            for node in nodes:
                rel = prefix + node["name"]
                out.append(rel)
                if node.get("children"):
                    walk(node["children"], rel + "/")

        walk(response.get_json()["tree"], "")
        return out


class TestWorkspaceStore(WorkspaceTestBase):
    """Registry load/save: synthesis, corrupt input, cap, rename and delete."""

    def test_missing_registry_synthesises_the_default_without_writing(self):
        self.assertFalse(os.path.isfile(nb.WORKSPACES_FILE))
        code, data = self.jget("/api/workspaces")
        self.assertEqual(code, 200)
        self.assertEqual([w["id"] for w in data["workspaces"]], ["default"])
        self.assertTrue(data["workspaces"][0]["is_default"])
        self.assertEqual(data["workspaces"][0]["path"], nb.DATA_DIR)
        # A read route never writes the server-owned registry...
        self.assertFalse(os.path.isfile(nb.WORKSPACES_FILE))
        self.assertEqual(self.jget("/api/tree")[0], 200)
        self.assertFalse(os.path.isfile(nb.WORKSPACES_FILE))
        # ...persistence belongs to a mutating route.
        ws = self.register("Added", self.make_root("added"))
        stored = self.read_registry()["items"]
        self.assertEqual([e["id"] for e in stored], ["default", ws["id"]])

    def test_corrupt_registry_never_500s_and_is_left_alone(self):
        corrupt = '{"items": ['
        with open(nb.WORKSPACES_FILE, "w", encoding="utf-8") as f:
            f.write(corrupt)
        before = self.file_stamp(nb.WORKSPACES_FILE)
        code, data = self.jget("/api/workspaces")
        self.assertEqual(code, 200)
        self.assertEqual([w["id"] for w in data["workspaces"]], ["default"])
        self.assertEqual(self.jget("/api/tree")[0], 200)
        self.assertEqual(self.file_stamp(nb.WORKSPACES_FILE), before)
        # The broken file is replaced only when a mutating route persists.
        ws = self.register("Added", self.make_root("added"))
        stored = self.read_registry()
        self.assertEqual([e["id"] for e in stored["items"]],
                         ["default", ws["id"]])

    def test_registry_that_is_not_an_object_is_ignored(self):
        with open(nb.WORKSPACES_FILE, "w", encoding="utf-8") as f:
            f.write("[]")
        code, data = self.jget("/api/workspaces")
        self.assertEqual(code, 200)
        self.assertEqual(len(data["workspaces"]), 1)
        self.assertTrue(data["workspaces"][0]["is_default"])

    def test_invalid_and_duplicate_entries_are_dropped(self):
        self.write_registry([
            "not-an-entry",
            {"id": "no-name", "path": "/tmp/x"},
            {"id": "blank-name", "name": "  ", "path": "/tmp/x"},
            {"id": "no-path", "name": "N"},
            {"id": "dup", "name": "First", "path": "/tmp/a"},
            {"id": "dup", "name": "Second", "path": "/tmp/b"},
        ])
        code, data = self.jget("/api/workspaces")
        self.assertEqual(code, 200)
        self.assertEqual([w["name"] for w in data["workspaces"]],
                         [nb.WORKSPACE_DEFAULT_NAME, "First"])

    def test_default_entry_moves_to_the_front(self):
        self.write_registry([
            {"id": "b-0001", "name": "B", "path": "/tmp/b"},
            {"id": "default", "name": "Renamed", "path": nb.DATA_DIR},
        ])
        code, data = self.jget("/api/workspaces")
        self.assertEqual(code, 200)
        self.assertEqual([w["id"] for w in data["workspaces"]],
                         ["default", "b-0001"])
        self.assertEqual(data["workspaces"][0]["name"], "Renamed")

    def test_missing_default_entry_is_synthesised(self):
        self.write_registry([{"id": "b-0001", "name": "B", "path": "/tmp/b"}])
        code, data = self.jget("/api/workspaces")
        self.assertEqual(code, 200)
        self.assertEqual([w["id"] for w in data["workspaces"]],
                         ["default", "b-0001"])
        # Synthesised in memory only; the stored file is unchanged.
        self.assertEqual([e["id"] for e in self.read_registry()["items"]],
                         ["b-0001"])
        # A rename persists the canonical registry, default included.
        r = self.client.patch("/api/workspaces/" + nb.WORKSPACE_DEFAULT_ID,
                              json={"name": "Mine"})
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        stored = self.read_registry()["items"]
        self.assertEqual([e["id"] for e in stored], ["default", "b-0001"])
        self.assertEqual(stored[0]["name"], "Mine")
        self.assertEqual(stored[0]["path"], nb.DATA_DIR)

    def test_startup_persist_writes_the_canonical_registry(self):
        self.write_registry([
            {"id": "b-0001", "name": "B", "path": "/tmp/b"},
            {"id": "default", "name": "Mine",
             "path": "/stale/install/notebook"},
        ])
        self.assertTrue(nb._persist_workspaces_if_changed())
        stored = self.read_registry()["items"]
        self.assertEqual([e["id"] for e in stored], ["default", "b-0001"])
        self.assertEqual(stored[0]["name"], "Mine")
        self.assertEqual(stored[0]["path"], nb.DATA_DIR)
        # Already canonical -> no write on the next boot.
        self.assertFalse(nb._persist_workspaces_if_changed())

    def test_stale_default_path_is_corrected_to_the_current_data_dir(self):
        self.write_registry([{"id": "default", "name": "Mine",
                              "path": "/old/install/notebook"}])
        items = nb.load_workspaces()
        self.assertEqual(items[0]["path"], nb.DATA_DIR)
        self.assertEqual(items[0]["name"], "Mine")
        code, data = self.jget("/api/workspaces")
        self.assertEqual(code, 200)
        self.assertEqual(data["workspaces"][0]["path"], nb.DATA_DIR)
        self.assertEqual(self.jget("/api/info")[1]["data_dir"], nb.DATA_DIR)

    def test_corrupt_registry_warns_once_across_requests(self):
        with open(nb.WORKSPACES_FILE, "w", encoding="utf-8") as f:
            f.write('{"items": [')
        nb._workspace_warn_seen.clear()
        before = self.file_stamp(nb.WORKSPACES_FILE)
        stderr = io.StringIO()
        with contextlib.redirect_stderr(stderr):
            for _ in range(3):
                self.assertEqual(self.jget("/api/workspaces")[0], 200)
                self.assertEqual(self.jget("/api/tree")[0], 200)
                self.assertEqual(self.client.get("/").status_code, 200)
        self.assertEqual(
            stderr.getvalue().count("workspaces.json ignored"), 1,
            stderr.getvalue())
        self.assertEqual(self.file_stamp(nb.WORKSPACES_FILE), before)

    def test_registry_is_capped_at_max_count(self):
        extras = [{"id": "ws-%02d" % i, "name": "W%d" % i,
                   "path": "/tmp/ws-%02d" % i} for i in range(40)]
        self.write_registry(
            [{"id": "default", "name": "Notebook", "path": nb.DATA_DIR}]
            + extras)
        code, data = self.jget("/api/workspaces")
        self.assertEqual(code, 200)
        self.assertEqual(len(data["workspaces"]), nb.WORKSPACE_MAX_COUNT)
        self.assertEqual(data["workspaces"][-1]["id"],
                         "ws-%02d" % (nb.WORKSPACE_MAX_COUNT - 2))

    def test_rename_keeps_id_path_and_default_flag(self):
        root = self.make_root()
        ws = self.register("B", root)
        r = self.client.patch("/api/workspaces/" + ws["id"],
                              json={"name": "Bee"})
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        renamed = r.get_json()["workspace"]
        self.assertEqual(renamed["id"], ws["id"])
        self.assertEqual(renamed["path"], ws["path"])
        self.assertEqual(renamed["name"], "Bee")
        self.assertFalse(renamed["is_default"])

    def test_rename_rejects_duplicate_name_case_insensitively(self):
        self.register("Alpha", self.make_root("a"))
        ws_b = self.register("Beta", self.make_root("b"))
        r = self.client.patch("/api/workspaces/" + ws_b["id"],
                              json={"name": "alpha"})
        self.assertEqual(r.status_code, 400)
        self.assertIn("already exists", r.get_json()["error"])

    def test_rename_allows_keeping_its_own_name(self):
        ws = self.register("Same", self.make_root())
        r = self.client.patch("/api/workspaces/" + ws["id"],
                              json={"name": "Same"})
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))

    def test_rename_rejects_empty_name_and_unknown_id(self):
        ws = self.register("B", self.make_root())
        r = self.client.patch("/api/workspaces/" + ws["id"],
                              json={"name": "  "})
        self.assertEqual(r.status_code, 400)
        self.assertIn("Give the workspace a name", r.get_json()["error"])
        r = self.client.patch("/api/workspaces/ghost", json={"name": "X"})
        self.assertEqual(r.status_code, 404)
        self.assertEqual(r.get_json()["error"], "Unknown workspace")

    def test_delete_removes_the_entry_but_keeps_the_files(self):
        root = self.make_root()
        note = os.path.join(root, "keep.md")
        with open(note, "w", encoding="utf-8") as f:
            f.write("keep")
        ws = self.register("B", root)
        r = self.client.delete("/api/workspaces/" + ws["id"])
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        self.assertTrue(r.get_json()["ok"])
        code, data = self.jget("/api/workspaces")
        self.assertEqual(code, 200)
        self.assertEqual([w["id"] for w in data["workspaces"]], ["default"])
        self.assertTrue(os.path.isfile(note))

    def test_delete_unknown_is_404_and_default_is_400(self):
        r = self.client.delete("/api/workspaces/ghost")
        self.assertEqual(r.status_code, 404)
        self.assertEqual(r.get_json()["code"], "unknown_workspace")
        r = self.client.delete("/api/workspaces/" + nb.WORKSPACE_DEFAULT_ID)
        self.assertEqual(r.status_code, 400)
        self.assertIn("default workspace", r.get_json()["error"])
        self.assertEqual(r.get_json()["code"], "default_not_removable")


class TestWorkspaceValidation(WorkspaceTestBase):
    """POST /api/workspaces: every documented 400 and the success shape."""

    def assert_rejected(self, body, message, code):
        r = self.post("/api/workspaces", body)
        self.assertEqual(r.status_code, 400, r.get_data(as_text=True))
        payload = r.get_json()
        self.assertIn(message, payload["error"])
        self.assertEqual(payload.get("code"), code, payload)

    def test_requires_name_and_path_fields(self):
        self.assert_rejected({"path": self.make_root()},
                             "Missing required field: name", "bad_body")
        self.assert_rejected({"name": "X"},
                             "Missing required field: path", "bad_body")

    def test_rejects_a_non_object_body(self):
        r = self.client.post("/api/workspaces", json=["nope"])
        self.assertEqual(r.status_code, 400)
        self.assertIn("JSON object", r.get_json()["error"])
        self.assertEqual(r.get_json()["code"], "bad_body")

    def test_rejects_empty_and_overlong_names(self):
        root = self.make_root()
        self.assert_rejected({"name": "", "path": root},
                             "Give the workspace a name", "name_empty")
        self.assert_rejected({"name": "   ", "path": root},
                             "Give the workspace a name", "name_empty")
        self.assert_rejected({"name": "x" * (nb.WORKSPACE_NAME_MAX + 1),
                              "path": root},
                             "Workspace names are limited to %d"
                             % nb.WORKSPACE_NAME_MAX, "name_too_long")

    def test_rejects_a_duplicate_name(self):
        self.register("Notes", self.make_root("one"))
        self.assert_rejected({"name": "notes", "path": self.make_root("two")},
                             "already exists", "name_duplicate")

    def test_rejects_relative_paths(self):
        self.assert_rejected({"name": "X", "path": "relative/notes"},
                             "Use an absolute path", "path_not_absolute")

    def test_rejects_a_missing_path(self):
        missing = os.path.join(self.make_root("parent"), "nope")
        self.assert_rejected({"name": "X", "path": missing},
                             "doesn't exist", "path_missing")

    def test_rejects_a_file(self):
        root = self.make_root()
        a_file = os.path.join(root, "note.md")
        with open(a_file, "w", encoding="utf-8") as f:
            f.write("x")
        self.assert_rejected({"name": "X", "path": a_file},
                             "is a file, not a folder", "path_not_directory")

    def test_rejects_a_path_inside_the_install_dir(self):
        inside = os.path.join(nb.BASE_DIR, "tests")
        self.assertTrue(os.path.isdir(inside))
        self.assert_rejected({"name": "X", "path": inside},
                             "inside the server's install folder",
                             "path_inside_install")
        self.assert_rejected({"name": "X", "path": nb.BASE_DIR},
                             "inside the server's install folder",
                             "path_inside_install")

    def test_rejects_a_path_inside_the_config_dir(self):
        self.assert_rejected({"name": "X", "path": nb.CONFIG_DIR},
                             "overlaps the server's install or config folder",
                             "path_inside_install")

    def test_rejects_a_path_that_contains_the_install_dir(self):
        outside = os.path.dirname(os.path.abspath(nb.BASE_DIR))
        self.assertTrue(os.path.isdir(outside))
        self.assert_rejected({"name": "X", "path": outside},
                             "overlaps the server's install or config folder",
                             "path_inside_install")

    def test_rejects_an_unreadable_folder(self):
        locked = os.path.join(self.make_root("locked"), "locked")
        os.makedirs(locked)
        os.chmod(locked, 0o000)
        try:
            if os.access(locked, os.R_OK | os.X_OK):
                self.skipTest("permissions not enforced for this user")
            self.assert_rejected({"name": "X", "path": locked},
                                 "can't be read", "path_unreadable")
        finally:
            os.chmod(locked, 0o700)

    def test_rejects_a_path_inside_an_existing_workspace(self):
        outer = self.make_root("outer")
        self.register("Outer", outer)
        inner = os.path.join(outer, "inner")
        os.makedirs(inner)
        r = self.post("/api/workspaces", {"name": "Inner", "path": inner})
        self.assertEqual(r.status_code, 400)
        self.assertIn('overlaps "Outer"', r.get_json()["error"])
        self.assertIn(outer, r.get_json()["error"])
        self.assertEqual(r.get_json()["code"], "path_overlap")

    def test_rejects_a_path_that_contains_an_existing_workspace(self):
        outer = self.make_root("outer")
        inner = os.path.join(outer, "inner")
        os.makedirs(inner)
        self.register("Inner", inner)
        r = self.post("/api/workspaces", {"name": "Outer", "path": outer})
        self.assertEqual(r.status_code, 400)
        self.assertIn('overlaps "Inner"', r.get_json()["error"])
        self.assertEqual(r.get_json()["code"], "path_overlap")

    def test_rejects_the_count_cap(self):
        extras = [{"id": "ws-%02d" % i, "name": "W%d" % i,
                   "path": "/tmp/ws-%02d" % i}
                  for i in range(nb.WORKSPACE_MAX_COUNT - 1)]
        self.write_registry(
            [{"id": "default", "name": "Notebook", "path": nb.DATA_DIR}]
            + extras)
        r = self.post("/api/workspaces",
                      {"name": "Extra", "path": self.make_root("extra")})
        self.assertEqual(r.status_code, 400)
        self.assertIn("At most %d workspaces" % nb.WORKSPACE_MAX_COUNT,
                      r.get_json()["error"])
        self.assertEqual(r.get_json()["code"], "too_many")

    def test_add_returns_the_public_shape_and_persists_it(self):
        root = self.make_root("added")
        ws = self.register("Added", root)
        self.assertEqual(ws["name"], "Added")
        self.assertEqual(ws["path"], os.path.realpath(root))
        self.assertTrue(ws["available"])
        self.assertFalse(ws["is_default"])
        self.assertTrue(ws["id"].startswith("added-"))
        code, data = self.jget("/api/workspaces")
        self.assertEqual(code, 200)
        self.assertIn(ws["id"], [w["id"] for w in data["workspaces"]])

    def test_add_stores_the_realpath_of_a_symlinked_folder(self):
        real = self.make_root("real")
        link = os.path.join(self.make_root("link"), "alias")
        os.symlink(real, link)
        ws = self.register("Linked", link)
        self.assertEqual(ws["path"], os.path.realpath(real))


class TestWorkspacePermissions(WorkspaceTestBase):
    """Admin gates registry writes; a viewer may list and switch roots."""

    ADMIN_PW = "ws-admin-pw-secret"
    VIEWER_PW = "ws-viewer-pw-secret"

    def setUp(self):
        super().setUp()
        nb._login_failures.clear()
        import bcrypt as _bcrypt
        with open(nb.AUTH_FILE, "w", encoding="utf-8") as f:
            json.dump({
                "secret": "workspace-test-secret-not-used-for-signing",
                "admin_password_hash": _bcrypt.hashpw(
                    self.ADMIN_PW.encode("utf-8"), _bcrypt.gensalt(12)
                ).decode(),
                "viewer_password_hash": _bcrypt.hashpw(
                    self.VIEWER_PW.encode("utf-8"), _bcrypt.gensalt(12)
                ).decode(),
            }, f)

    def login(self, password):
        client = nb.app.test_client()
        r = client.post("/api/login", json={"password": password})
        self.assertEqual(r.status_code, 200,
                         r.get_data(as_text=True))
        return client

    def admin(self):
        return self.login(self.ADMIN_PW)

    def viewer(self):
        return self.login(self.VIEWER_PW)

    def test_anonymous_is_refused(self):
        self.assertEqual(self.client.get("/api/workspaces").status_code, 401)
        self.assertEqual(
            self.post("/api/workspaces", {"name": "X", "path": "/tmp"}).status_code,
            401)
        self.assertEqual(
            self.client.patch("/api/workspaces/default",
                              json={"name": "X"}).status_code, 401)
        self.assertEqual(
            self.client.delete("/api/workspaces/default").status_code, 401)

    def test_admin_can_add_rename_remove_and_write_state(self):
        admin = self.admin()
        root = self.make_root()
        r = admin.post("/api/workspaces", json={"name": "B", "path": root})
        self.assertEqual(r.status_code, 201, r.get_data(as_text=True))
        wid = r.get_json()["workspace"]["id"]
        r = admin.patch("/api/workspaces/" + wid, json={"name": "Bee"})
        self.assertEqual(r.status_code, 200)
        r = admin.post("/api/workspace-state",
                       json={"id": wid, "state": {"lastFile": "a.md"},
                             "base": {}})
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        self.assertEqual(r.get_json()["rev"], 1)
        r = admin.get("/api/workspace-state?id=" + wid)
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        self.assertEqual(r.get_json()["state"], {"lastFile": "a.md"})
        r = admin.delete("/api/workspaces/" + wid)
        self.assertEqual(r.status_code, 200)

    def test_viewer_can_list_and_switch(self):
        admin = self.admin()
        root = self.make_root()
        wid = admin.post("/api/workspaces",
                         json={"name": "B", "path": root}
                         ).get_json()["workspace"]["id"]
        viewer = self.viewer()
        r = viewer.get("/api/workspaces")
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.get_json()["active"], "default")
        r = viewer.post("/api/workspaces/active", json={"id": wid})
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        self.assertEqual(r.get_json()["active"], wid)
        self.assertEqual(viewer.get("/api/workspaces").get_json()["active"],
                         wid)

    def test_viewer_is_refused_on_every_registry_write(self):
        admin = self.admin()
        wid = admin.post("/api/workspaces",
                         json={"name": "B", "path": self.make_root()}
                         ).get_json()["workspace"]["id"]
        viewer = self.viewer()
        for r in (
            viewer.post("/api/workspaces",
                        json={"name": "C", "path": self.make_root()}),
            viewer.patch("/api/workspaces/" + wid, json={"name": "Bee"}),
            viewer.delete("/api/workspaces/" + wid),
        ):
            self.assertEqual(r.status_code, 403)
            self.assertEqual(r.get_json()["code"], "not_admin",
                             r.get_data(as_text=True))
        # /api/workspace-state is gated by workspace_admin_required, which is
        # the same wrapper as the three registry mutations, so its 403 names
        # the code too.
        r = viewer.post("/api/workspace-state",
                        json={"id": wid, "state": {}, "base": {}})
        self.assertEqual(r.status_code, 403)
        self.assertEqual(r.get_json()["code"], "not_admin")
        # None of the refused calls changed the registry.
        self.assertEqual(
            len(admin.get("/api/workspaces").get_json()["workspaces"]), 2)

    def test_logout_clears_the_bound_workspace(self):
        admin = self.admin()
        wid = admin.post("/api/workspaces",
                         json={"name": "B", "path": self.make_root()}
                         ).get_json()["workspace"]["id"]
        r = admin.post("/api/workspaces/active", json={"id": wid})
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        with admin.session_transaction() as sess:
            self.assertEqual(sess.get("workspace"), wid)
            self.assertEqual(sess.get("role"), "admin")
        self.assertEqual(admin.post("/api/logout").status_code, 200)
        with admin.session_transaction() as sess:
            self.assertIsNone(sess.get("workspace"))
            self.assertIsNone(sess.get("role"))
        # Logged out, the client is gated again instead of holding the root.
        self.assertEqual(admin.get("/api/workspaces").status_code, 401)

    def test_shell_does_not_list_workspaces_to_an_anonymous_client(self):
        admin = self.admin()
        admin.post("/api/workspaces",
                   json={"name": "SecretRoot", "path": self.make_root()})
        html = self.client.get("/").get_data(as_text=True)
        self.assertNotIn("SecretRoot", html)

    def test_shell_boot_always_carries_workspace_id_and_role(self):
        admin = self.admin()
        admin.post("/api/workspaces",
                   json={"name": "ViewerVisible", "path": self.make_root()})
        # Anonymous: the id and the (empty) role are painted so the shell can
        # resolve a header; the name, path and list are withheld.
        html = self.client.get("/").get_data(as_text=True)
        self.assertIn('data-workspace="%s"' % nb.WORKSPACE_DEFAULT_ID, html)
        self.assertIn('data-role=""', html)
        self.assertNotIn("data-workspaces=", html)
        # A viewer gets the role and the workspace list.
        html = self.viewer().get("/").get_data(as_text=True)
        self.assertIn('data-role="viewer"', html)
        self.assertIn("data-workspaces=", html)
        self.assertIn("ViewerVisible", html)

    def test_auth_off_loopback_may_change_workspaces(self):
        # No auth.json -> auth layer off; the test client is 127.0.0.1.
        os.remove(nb.AUTH_FILE)
        r = self.post("/api/workspaces",
                      {"name": "B", "path": self.make_root()})
        self.assertEqual(r.status_code, 201, r.get_data(as_text=True))

    def test_auth_off_non_loopback_is_refused_on_writes(self):
        os.remove(nb.AUTH_FILE)
        root = self.make_root()
        r = self.client.post("/api/workspaces", json={"name": "B", "path": root},
                             environ_base={"REMOTE_ADDR": "10.9.8.7"})
        self.assertEqual(r.status_code, 403)
        self.assertIn("another machine", r.get_json()["error"])
        self.assertEqual(r.get_json()["code"], "loopback_required")
        # Reads are still open in auth-off mode, from anywhere.
        self.assertEqual(
            self.client.get("/api/workspaces",
                            environ_base={"REMOTE_ADDR": "10.9.8.7"}).status_code,
            200)
        # Rename and delete are guarded by the same wrapper.
        ws = self.register("B", root)
        r = self.client.patch("/api/workspaces/" + ws["id"],
                              json={"name": "Bee"},
                              environ_base={"REMOTE_ADDR": "10.9.8.7"})
        self.assertEqual(r.status_code, 403)
        self.assertEqual(r.get_json()["code"], "loopback_required")
        r = self.client.delete("/api/workspaces/" + ws["id"],
                               environ_base={"REMOTE_ADDR": "10.9.8.7"})
        self.assertEqual(r.status_code, 403)
        self.assertEqual(r.get_json()["code"], "loopback_required")

    def test_auth_off_forwarded_header_is_refused_even_from_loopback(self):
        # A reverse proxy on the same host dials in from 127.0.0.1, so the
        # peer address cannot separate a LAN client from a local one; the
        # forwarding header is the only signal.
        os.remove(nb.AUTH_FILE)
        root = self.make_root()
        for header in nb.PROXY_FORWARD_HEADERS:
            with self.subTest(header=header):
                r = self.client.post(
                    "/api/workspaces", json={"name": "B", "path": root},
                    headers={header: "203.0.113.9"})
                self.assertEqual(r.status_code, 403,
                                 r.get_data(as_text=True))
                self.assertEqual(r.get_json()["code"], "loopback_required")
        # Nothing was registered by the refused calls.
        self.assertFalse(os.path.isfile(nb.WORKSPACES_FILE))
        # Rename is guarded by the same wrapper.
        ws = self.register("B", root)
        r = self.client.patch("/api/workspaces/" + ws["id"],
                              json={"name": "Bee"},
                              headers={"X-Forwarded-For": "203.0.113.9"})
        self.assertEqual(r.status_code, 403)
        self.assertEqual(r.get_json()["code"], "loopback_required")
        self.assertEqual(
            [e["name"] for e in self.read_registry()["items"]],
            [nb.WORKSPACE_DEFAULT_NAME, "B"])

    def test_auth_off_forwarded_header_does_not_gate_reads(self):
        os.remove(nb.AUTH_FILE)
        r = self.client.get("/api/workspaces",
                            headers={"X-Forwarded-For": "203.0.113.9"})
        self.assertEqual(r.status_code, 200)


class TestWorkspaceResolution(WorkspaceTestBase):
    """Header -> session -> default, and the unknown-id answers."""

    def test_header_selects_the_tree_and_info_root(self):
        root = self.make_root()
        ws = self.register("B", root)
        hdr = {nb.WORKSPACE_HEADER: ws["id"]}
        self.post_file("b-only.md", "B", headers=hdr)
        self.assertIn("b-only.md",
                      self.tree_names(self.client.get("/api/tree", headers=hdr)))
        self.assertNotIn("b-only.md", self.tree_names(self.client.get("/api/tree")))
        info = self.client.get("/api/info", headers=hdr).get_json()
        self.assertEqual(info["data_dir"], root)
        self.assertEqual(info["workspace"], ws["id"])
        self.assertEqual(self.client.get("/api/workspaces", headers=hdr)
                         .get_json()["active"], ws["id"])

    def post_file(self, rel, content, headers=None):
        r = self.client.post("/api/file", json={"path": rel, "content": content},
                             headers=headers or {})
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))

    def test_unknown_header_is_404_on_data_routes_only(self):
        ghost = {nb.WORKSPACE_HEADER: "ghost"}
        for method, url, body in self.DATA_ROUTE_CALLS:
            r = self.call(self.client, method, url, body, ghost)
            self.assertEqual(r.status_code, 404, url)
            self.assertEqual(r.get_json(),
                             {"error": "Unknown workspace",
                              "code": "unknown_workspace"}, url)
        # Shell, auth and registry-level routes still answer: a tab whose
        # workspace was removed must be able to recover.
        for method, url, body in (self.NON_DATA_ROUTE_CALLS
                                  + self.PUBLIC_ROUTE_CALLS):
            r = self.call(self.client, method, url, body, ghost)
            self.assertNotEqual(r.status_code, 404, url)

    def test_unknown_session_id_is_404_on_data_routes_only(self):
        self.set_session_workspace("ghost")
        for method, url, body in self.DATA_ROUTE_CALLS:
            r = self.call(self.client, method, url, body)
            self.assertEqual(r.status_code, 404, url)
            self.assertEqual(r.get_json(),
                             {"error": "Unknown workspace",
                              "code": "unknown_workspace"}, url)
        for method, url, body in (self.NON_DATA_ROUTE_CALLS
                                  + self.PUBLIC_ROUTE_CALLS):
            r = self.call(self.client, method, url, body)
            self.assertNotEqual(r.status_code, 404, url)

    def test_unknown_id_is_401_not_404_when_unauthenticated(self):
        # The id oracle: an anonymous caller must not be able to tell a real
        # workspace id from a deleted one, so both answer 401 on every
        # registry-backed route.
        self.enable_auth()
        anon = nb.app.test_client()
        for method, url, body in (self.DATA_ROUTE_CALLS
                                  + self.NON_DATA_ROUTE_CALLS):
            known = self.call(anon, method, url, body)
            ghost = self.call(anon, method, url, body,
                              {nb.WORKSPACE_HEADER: "ghost"})
            self.assertEqual(known.status_code, 401, url)
            self.assertEqual(ghost.status_code, 401, url)
        # Public routes stay public, with either id.
        for method, url, body in self.PUBLIC_ROUTE_CALLS:
            self.assertEqual(self.call(anon, method, url, body).status_code,
                             200, url)
            self.assertEqual(
                self.call(anon, method, url, body,
                          {nb.WORKSPACE_HEADER: "ghost"}).status_code,
                200, url)

    def test_authenticated_unknown_id_is_404_on_data_routes_only(self):
        pw = self.enable_auth()
        client = nb.app.test_client()
        self.assertEqual(client.post("/api/login", json={"password": pw}
                                     ).status_code, 200)
        ghost = {nb.WORKSPACE_HEADER: "ghost"}
        for method, url, body in self.DATA_ROUTE_CALLS:
            r = self.call(client, method, url, body, ghost)
            self.assertEqual(r.status_code, 404, url)
        for method, url, body in (self.NON_DATA_ROUTE_CALLS
                                  + self.PUBLIC_ROUTE_CALLS):
            r = self.call(client, method, url, body, ghost)
            self.assertNotEqual(r.status_code, 404, url)
        self.assertEqual(client.get("/api/info", headers=ghost).get_json(),
                         {"data_dir": nb.DATA_DIR,
                          "config_dir": nb.CONFIG_DIR,
                          "workspace": nb.WORKSPACE_DEFAULT_ID})

    def test_unknown_header_on_shell_falls_back_and_never_500s(self):
        r = self.client.get("/", headers={nb.WORKSPACE_HEADER: "ghost"})
        self.assertEqual(r.status_code, 200)
        self.assertIn(b'data-workspace="default"', r.data)

    def test_stale_session_id_on_shell_falls_back_and_is_cleared(self):
        self.set_session_workspace("ghost")
        r = self.client.get("/")
        self.assertEqual(r.status_code, 200)
        self.assertIn(b'data-workspace="default"', r.data)
        self.assertIsNone(self.session_workspace())

    def test_session_switch_changes_the_root(self):
        root = self.make_root()
        ws = self.register("B", root)
        r = self.post("/api/workspaces/active", {"id": ws["id"]})
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        self.assertEqual(r.get_json(), {"ok": True, "active": ws["id"]})
        self.post_file("session-only.md", "B")
        self.assertTrue(os.path.isfile(os.path.join(root, "session-only.md")))
        self.assertIn("session-only.md", self.tree_names(self.client.get("/api/tree")))
        self.assertEqual(self.jget("/api/info")[1]["workspace"], ws["id"])

    def test_header_beats_the_session(self):
        root_b = self.make_root("b")
        root_c = self.make_root("c")
        ws_b = self.register("B", root_b)
        ws_c = self.register("C", root_c)
        self.assertEqual(
            self.post("/api/workspaces/active", {"id": ws_b["id"]}).status_code,
            200)
        hdr = {nb.WORKSPACE_HEADER: ws_c["id"]}
        info = self.client.get("/api/info", headers=hdr).get_json()
        self.assertEqual(info["workspace"], ws_c["id"])
        self.assertEqual(info["data_dir"], root_c)

    def test_switch_rejects_unknown_empty_and_non_string_ids(self):
        r = self.post("/api/workspaces/active", {"id": "ghost"})
        self.assertEqual(r.status_code, 404)
        self.assertEqual(r.get_json()["error"], "Unknown workspace")
        self.assertEqual(r.get_json()["code"], "unknown_workspace")
        r = self.post("/api/workspaces/active", {"id": ""})
        self.assertEqual(r.status_code, 400)
        r = self.post("/api/workspaces/active", {"id": 7})
        self.assertEqual(r.status_code, 400)
        r = self.post("/api/workspaces/active", {})
        self.assertEqual(r.status_code, 400)
        self.assertIn("Missing required field: id", r.get_json()["error"])

    def test_removing_the_workspace_a_session_sits_on_clears_it(self):
        ws = self.register("B", self.make_root())
        self.assertEqual(
            self.post("/api/workspaces/active", {"id": ws["id"]}).status_code,
            200)
        self.assertEqual(self.session_workspace(), ws["id"])
        self.assertEqual(
            self.client.delete("/api/workspaces/" + ws["id"]).status_code, 200)
        self.assertIsNone(self.session_workspace())
        # The next read falls back to the default instead of 404ing.
        self.assertEqual(self.jget("/api/tree")[0], 200)

    def test_shell_boot_paints_the_active_workspace(self):
        ws = self.register("Alpha", self.make_root())
        html = self.client.get(
            "/", headers={nb.WORKSPACE_HEADER: ws["id"]}).get_data(as_text=True)
        self.assertIn('data-workspace="%s"' % ws["id"], html)
        self.assertIn("Alpha", html)

    def test_vanished_workspace_stays_listed_with_an_empty_tree(self):
        root = self.make_root()
        ws = self.register("B", root)
        hdr = {nb.WORKSPACE_HEADER: ws["id"]}
        shutil.rmtree(root)
        code, data = self.jget("/api/workspaces")
        self.assertEqual(code, 200)
        entry = [w for w in data["workspaces"] if w["id"] == ws["id"]][0]
        self.assertFalse(entry["available"])
        r = self.client.get("/api/tree", headers=hdr)
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.get_json()["tree"], [])


class TestWorkspaceDataIsolation(WorkspaceTestBase):
    """Files written through one root never leak into another."""

    def test_file_created_in_one_workspace_is_absent_from_the_default_tree(self):
        root_b = self.make_root("b")
        ws = self.register("B", root_b)
        hdr = {nb.WORKSPACE_HEADER: ws["id"]}
        self.client.post("/api/file", json={"path": "b-only.md", "content": "B"},
                         headers=hdr)
        self.assertTrue(os.path.isfile(os.path.join(root_b, "b-only.md")))
        self.assertFalse(os.path.isfile(os.path.join(nb.DATA_DIR, "b-only.md")))
        self.assertIn("b-only.md",
                      self.tree_names(self.client.get("/api/tree", headers=hdr)))
        self.assertNotIn("b-only.md",
                         self.tree_names(self.client.get("/api/tree")))

    def test_delete_in_one_workspace_leaves_the_same_path_in_default(self):
        root_b = self.make_root("b")
        ws = self.register("B", root_b)
        hdr = {nb.WORKSPACE_HEADER: ws["id"]}
        for headers in ({}, hdr):
            r = self.client.post(
                "/api/file",
                json={"path": "shared.md", "content": "same name"},
                headers=headers)
            self.assertEqual(r.status_code, 200)
        r = self.client.post("/api/delete", json={"path": "shared.md"},
                             headers=hdr)
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        self.assertFalse(os.path.isfile(os.path.join(root_b, "shared.md")))
        self.assertTrue(os.path.isfile(os.path.join(nb.DATA_DIR, "shared.md")))
        r = self.client.get("/api/file?path=shared.md")
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.get_json()["content"], "same name")


class TestWorkspacePathGuards(WorkspaceTestBase):
    """The root and `..` guards still hold when the root is not the default."""

    def non_default(self):
        root = self.make_root("b")
        ws = self.register("B", root)
        return root, {nb.WORKSPACE_HEADER: ws["id"]}

    def test_delete_move_and_copy_of_the_root_are_refused(self):
        root, hdr = self.non_default()
        for route, body in (
            ("/api/delete", {"path": "."}),
            ("/api/move", {"from": ".", "to": "moved"}),
            ("/api/copy", {"from": ".", "to": "copied"}),
        ):
            r = self.client.post(route, json=body, headers=hdr)
            self.assertEqual(r.status_code, 400,
                             "%s: %s" % (route, r.get_data(as_text=True)))
            self.assertEqual(r.get_json()["error"], "Invalid path")
        # The root folder itself is still there.
        self.assertTrue(os.path.isdir(root))

    def test_delete_of_the_default_root_is_refused(self):
        r = self.post("/api/delete", {"path": "."})
        self.assertEqual(r.status_code, 400)
        self.assertTrue(os.path.isdir(nb.DATA_DIR))

    def test_dotdot_traversal_is_blocked_in_a_non_default_workspace(self):
        _, hdr = self.non_default()
        r = self.client.post(
            "/api/delete",
            json={"path": "../notebook/Welcome.md"}, headers=hdr)
        self.assertEqual(r.status_code, 400)
        self.assertEqual(r.get_json()["error"], "Invalid path")
        r = self.client.post(
            "/api/move",
            json={"from": "../notebook/Welcome.md", "to": "stolen.md"},
            headers=hdr)
        self.assertEqual(r.status_code, 400)
        r = self.client.post(
            "/api/copy",
            json={"from": "../notebook/Welcome.md", "to": "stolen.md"},
            headers=hdr)
        self.assertEqual(r.status_code, 400)
        r = self.client.post(
            "/api/file",
            json={"path": "../notebook/evil.md", "content": "x"}, headers=hdr)
        self.assertEqual(r.status_code, 400)
        self.assertEqual(
            self.client.get("/api/file?path=../notebook/Welcome.md",
                            headers=hdr).status_code, 400)
        self.assertEqual(
            self.client.get("/api/ls?path=../notebook", headers=hdr).status_code,
            400)
        self.assertTrue(os.path.isfile(
            os.path.join(nb.DATA_DIR, "Welcome.md")))
        self.assertFalse(os.path.isfile(
            os.path.join(nb.DATA_DIR, "evil.md")))

    def test_dotdot_traversal_is_blocked_in_the_default_workspace(self):
        self.assertEqual(
            self.client.get("/api/file?path=../config/config.json").status_code,
            400)
        r = self.client.post("/api/delete",
                             json={"path": "../config/config.json"})
        self.assertEqual(r.status_code, 400)
        self.assertTrue(os.path.isfile(nb.CONFIG_FILE))


class TestWorkspaceConfigState(WorkspaceTestBase):
    """config.json + state.json: the startup split, the scoped-key strip, and
    the state itself."""

    LEGACY = {
        "lastFile": "a.md",
        "openFiles": ["a.md"],
        "activeFile": "a.md",
        "pinnedFiles": ["a.md"],
        "recentFiles": ["a.md"],
        "bookmarks": ["a.md"],
        "pinnedFolders": ["notes"],
    }

    def post_state(self, wid, state, base=None):
        """POST /api/workspace-state with the versioned sync body shape."""
        body = {"id": wid, "state": state}
        if base is not None:
            body["base"] = base
        return self.post("/api/workspace-state", body)

    def test_startup_migration_moves_legacy_keys_once(self):
        cfg = dict(self.LEGACY)
        cfg.update({"theme": "light", "sidebarWidth": 300,
                    "shortcuts": {"x": "y"}})
        self.write_config(cfg)
        self.assertNotIn("workspaceState", self.read_config_file())
        self.run_startup_maintenance()
        # The fold puts the legacy keys under the default workspace, the
        # split carries that entry into state.json, and the prefs file keeps
        # nothing scoped.
        disk = self.read_config_file()
        self.assertEqual(self.stored_states(),
                         {nb.WORKSPACE_DEFAULT_ID: self.LEGACY})
        for key in self.LEGACY:
            self.assertNotIn(key, disk)
        for key in nb._CONFIG_STATE_KEYS:
            self.assertNotIn(key, disk)
        self.assertEqual(disk["theme"], "light")
        self.assertEqual(disk["sidebarWidth"], 300)
        self.assertEqual(disk["shortcuts"], {"x": "y"})
        code, data = self.jget("/api/config")
        self.assertEqual(code, 200)
        self.assertEqual(data["workspaceState"],
                         {nb.WORKSPACE_DEFAULT_ID: self.LEGACY})
        for key, value in disk.items():
            self.assertEqual(data[key], value)

    def test_startup_migration_is_idempotent(self):
        self.write_config(dict(self.LEGACY))
        self.run_startup_maintenance()
        first_config = self.file_stamp(nb.CONFIG_FILE)
        first_state = self.file_stamp(nb.STATE_FILE)
        self.run_startup_maintenance()
        self.assertEqual(self.file_stamp(nb.CONFIG_FILE), first_config)
        self.assertEqual(self.file_stamp(nb.STATE_FILE), first_state)
        first = self.jget("/api/config")[1]
        self.assertEqual(first["workspaceState"],
                         {nb.WORKSPACE_DEFAULT_ID: self.LEGACY})
        second = self.jget("/api/config")[1]
        self.assertEqual(first, second)
        self.assertEqual(self.file_stamp(nb.CONFIG_FILE), first_config)
        self.assertEqual(self.file_stamp(nb.STATE_FILE), first_state)

    def test_get_config_is_read_only(self):
        self.write_config(dict(self.LEGACY))
        before = self.file_stamp(nb.CONFIG_FILE)
        code, data = self.jget("/api/config")
        self.assertEqual(code, 200)
        # The prefs are returned as stored, with empty state maps spliced in:
        # a GET never migrates and never creates state.json.
        self.assertEqual(data["lastFile"], "a.md")
        self.assertEqual(data["workspaceState"], {})
        self.assertEqual(data["workspaceStateRev"], {})
        self.assertEqual(self.file_stamp(nb.CONFIG_FILE), before)
        self.assertFalse(os.path.isfile(nb.STATE_FILE))

    def test_post_config_strips_scoped_keys_and_keeps_the_stored_state(self):
        # docs/architecture/sessions.md §17.2: the whole-blob route is not a
        # state writer. It cannot even reach the state now: the keys are
        # stripped from the body and state.json is never opened.
        self.write_state({
            nb.WORKSPACE_DEFAULT_ID: {
                "lastFile": "stored.md", "openFiles": ["stored.md"],
            }}, {nb.WORKSPACE_DEFAULT_ID: 4})
        before = self.file_stamp(nb.STATE_FILE)
        r = self.post("/api/config", {
            "theme": "light",
            "lastFile": "a.md",
            "openFiles": ["a.md"],
            "workspaceState": {"b-0001": {"lastFile": "b.md"}},
            "workspaceStateRev": {nb.WORKSPACE_DEFAULT_ID: 99},
        })
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        disk = self.read_config_file()
        self.assertEqual(disk["theme"], "light")
        self.assertEqual(self.stored_states(), {
            nb.WORKSPACE_DEFAULT_ID: {"lastFile": "stored.md",
                                      "openFiles": ["stored.md"]},
        })
        self.assertEqual(self.stored_revs(), {nb.WORKSPACE_DEFAULT_ID: 4})
        self.assertEqual(self.file_stamp(nb.STATE_FILE), before)
        for key in nb._WORKSPACE_SCOPED_CONFIG_KEYS + nb._CONFIG_STATE_KEYS:
            self.assertNotIn(key, disk)

    SESSIONS = [
        {"id": "main", "name": "Main",
         "openFiles": ["notes/a.md", "notes/b.md"],
         "activeFile": "notes/b.md"},
        {"id": "reading", "name": "Reading", "openFiles": [],
         "activeFile": None},
    ]

    def test_post_config_keeps_the_stored_sessions_and_ignores_body_ones(self):
        # A page loaded before the sync change cannot create, delete or
        # reorder a session through the whole-blob route (§17.2).
        self.write_state({
            nb.WORKSPACE_DEFAULT_ID: {
                "sessions": self.SESSIONS,
                "activeSessionId": "main",
            }}, {nb.WORKSPACE_DEFAULT_ID: 2})
        r = self.post("/api/config", {
            "theme": "light",
            "lastFile": "notes/b.md",
            "sessions": [{"id": "only", "name": "Only", "openFiles": [],
                          "activeFile": None}],
            "activeSessionId": "only",
        })
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        disk = self.read_config_file()
        self.assertEqual(self.stored_states(), {
            nb.WORKSPACE_DEFAULT_ID: {
                "sessions": self.SESSIONS,
                "activeSessionId": "main",
            },
        })
        self.assertEqual(self.stored_revs(), {nb.WORKSPACE_DEFAULT_ID: 2})
        for key in ("sessions", "activeSessionId", "lastFile"):
            self.assertNotIn(key, disk)
        self.assertEqual(disk["theme"], "light")
        self.assertTrue(
            set(nb._WORKSPACE_SCOPED_CONFIG_KEYS) >=
            {"sessions", "activeSessionId"})

    def test_workspace_state_round_trips_the_session_shape(self):
        state = {
            "sessions": self.SESSIONS,
            "activeSessionId": "main",
            "pinnedFiles": ["Welcome.md"],
            "openFiles": ["Welcome.md", "notes/a.md", "notes/b.md"],
            "activeFile": "notes/b.md",
        }
        # Nothing is stored yet, so the merge has no server copy to keep and
        # the result is the state as sent.
        r = self.post_state("default", state, {})
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        body = r.get_json()
        self.assertEqual(body["ok"], True)
        self.assertEqual(body["id"], "default")
        self.assertEqual(body["rev"], 1)
        self.assertEqual(body["state"], state)
        stored = self.stored_states()["default"]
        self.assertEqual(stored["sessions"], self.SESSIONS)
        self.assertEqual(stored["activeSessionId"], "main")
        # A current client sends the state it holds as `base`, so the same
        # shape round-trips unchanged on the next write.
        r = self.post_state("default", state, state)
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        self.assertEqual(r.get_json()["rev"], 2)
        self.assertEqual(r.get_json()["state"], state)
        self.assertEqual(self.stored_states()["default"], state)

    def test_workspace_state_refuses_an_old_client_write_without_a_base(self):
        # A tab loaded before sync posts the old body (no base). It is
        # refused, which is what stops it from dropping the sessions it
        # never saw; the stored entry is left untouched.
        self.write_state({"default": {
            "sessions": self.SESSIONS,
            "activeSessionId": "main",
            "lastFile": "notes/a.md",
        }})
        before = self.file_stamp(nb.STATE_FILE)
        r = self.post("/api/workspace-state",
                      {"id": "default", "state": {"lastFile": "notes/b.md"}})
        self.assertEqual(r.status_code, 400)
        self.assertEqual(r.get_json()["code"], "bad_body")
        self.assertIn("base", r.get_json()["error"])
        self.assertEqual(self.file_stamp(nb.STATE_FILE), before)

    def test_workspace_state_accepts_a_new_sessions_array(self):
        # A current client may replace the sessions (including deleting
        # one); matching its base to the stored entry stores it unchanged.
        stored = {"sessions": self.SESSIONS, "activeSessionId": "main"}
        self.write_state({"default": dict(stored)})
        new = [{"id": "only", "name": "Only", "openFiles": [],
                "activeFile": None}]
        state = {"sessions": new, "activeSessionId": "only"}
        r = self.post_state("default", state, stored)
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        self.assertEqual(r.get_json()["state"], state)
        entry = self.stored_states()["default"]
        self.assertEqual(entry["sessions"], new)
        self.assertEqual(entry["activeSessionId"], "only")

    def test_workspace_state_does_not_invent_sessions_without_stored_ones(self):
        # A write must not gain empty session keys the client never sent:
        # an entry written before sessions existed stays free of them.
        stored = {"lastFile": "notes/a.md"}
        self.write_state({"default": dict(stored)})
        r = self.post_state("default", {"lastFile": "notes/b.md"}, stored)
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        entry = self.stored_states()["default"]
        self.assertEqual(entry, {"lastFile": "notes/b.md"})

    def test_post_config_keeps_other_workspace_state(self):
        # The body's copy of another workspace's entry is dropped: only that
        # workspace's own state write may change it.
        self.write_state({
            "b-0001": {"lastFile": "b.md", "openFiles": ["b.md"]},
        }, {"b-0001": 7})
        r = self.post("/api/config", {
            "theme": "dark",
            "lastFile": "a.md",
            "workspaceState": {
                "b-0001": {"lastFile": "clobbered.md"},
                "default": {"lastFile": "a.md"},
            },
        })
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        cfg = self.read_config_file()
        self.assertEqual(self.stored_states(), {
            "b-0001": {"lastFile": "b.md", "openFiles": ["b.md"]},
        })
        self.assertEqual(self.stored_revs(), {"b-0001": 7})
        self.assertNotIn("lastFile", cfg)

    def test_post_config_refuses_a_corrupt_config_read(self):
        # A POST still refuses to replace a prefs file it cannot parse, even
        # though the state now lives elsewhere: the file may hold a
        # hand-edited setting worth more than the one being saved.
        for corrupt in ('{"theme": [', "[]", '"text"'):
            with self.subTest(corrupt=corrupt):
                with open(nb.CONFIG_FILE, "w", encoding="utf-8") as f:
                    f.write(corrupt)
                before = self.file_stamp(nb.CONFIG_FILE)
                r = self.post("/api/config", {"theme": "dark"})
                self.assertEqual(r.status_code, 500,
                                 r.get_data(as_text=True))
                self.assertEqual(r.get_json()["code"], "write_failed")
                self.assertIn("Could not write config",
                              r.get_json()["error"])
                self.assertEqual(self.file_stamp(nb.CONFIG_FILE), before)

    def test_existing_workspace_state_is_moved_by_the_split(self):
        cfg = dict(self.LEGACY)
        cfg["workspaceState"] = {"b-0001": {"lastFile": "b.md"}}
        self.write_config(cfg)
        self.run_startup_maintenance()
        self.assertEqual(self.stored_states(),
                         {"b-0001": {"lastFile": "b.md"}})
        self.assertNotIn("workspaceState", self.read_config_file())
        code, data = self.jget("/api/config")
        self.assertEqual(code, 200)
        self.assertEqual(data["workspaceState"],
                         {"b-0001": {"lastFile": "b.md"}})
        # A present workspaceState means an aware client already wrote the
        # file, so the fold leaves the legacy top-level key alone; the split
        # then leaves that key in the prefs file, where the ACP preamble still
        # reads it as the pre-workspace fallback.
        self.assertEqual(data["lastFile"], "a.md")
        self.assertEqual(self.read_config_file()["lastFile"], "a.md")

    def test_empty_config_is_not_rewritten_by_migration(self):
        self.write_config({"theme": "dark"})
        before = self.file_stamp(nb.CONFIG_FILE)
        self.run_startup_maintenance()
        self.assertEqual(self.file_stamp(nb.CONFIG_FILE), before)
        self.assertFalse(os.path.isfile(nb.STATE_FILE))
        code, data = self.jget("/api/config")
        self.assertEqual(code, 200)
        self.assertEqual(data["theme"], "dark")
        self.assertEqual(data["workspaceState"], {})

    def test_workspace_state_merges_and_preserves_other_entries(self):
        self.write_config({"theme": "dark"})
        self.write_state({"b-0001": {"lastFile": "b.md"}}, {"b-0001": 3})
        r = self.post_state("default", {"lastFile": "a.md"}, {})
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        self.assertEqual(r.get_json(), {
            "ok": True, "id": "default", "rev": 1,
            "state": {"lastFile": "a.md"},
        })
        self.assertEqual(self.read_config_file()["theme"], "dark")
        self.assertEqual(self.stored_states()["b-0001"],
                         {"lastFile": "b.md"})
        self.assertEqual(self.stored_states()["default"],
                         {"lastFile": "a.md"})
        self.assertEqual(self.stored_revs(),
                         {"b-0001": 3, "default": 1})
        # A second write replaces only its own entry and bumps only its own
        # rev.
        self.post_state("default", {"lastFile": "c.md"},
                        {"lastFile": "a.md"})
        self.assertEqual(self.stored_states()["default"],
                         {"lastFile": "c.md"})
        self.assertEqual(self.stored_states()["b-0001"],
                         {"lastFile": "b.md"})
        self.assertEqual(self.stored_revs(), {"b-0001": 3, "default": 2})

    def test_workspace_state_rejects_bad_bodies(self):
        r = self.post("/api/workspace-state", {"id": "default", "base": {}})
        self.assertEqual(r.status_code, 400)
        self.assertIn("Missing required field: state", r.get_json()["error"])
        self.assertEqual(r.get_json()["code"], "bad_body")
        r = self.post("/api/workspace-state",
                      {"id": "default", "state": {}})
        self.assertEqual(r.status_code, 400)
        self.assertIn("Missing required field: base", r.get_json()["error"])
        self.assertEqual(r.get_json()["code"], "bad_body")
        for bad in ([1], "x", 3, None):
            r = self.post("/api/workspace-state",
                          {"id": "default", "state": bad, "base": {}})
            self.assertEqual(r.status_code, 400, "state=%r" % (bad,))
            self.assertEqual(r.get_json()["error"],
                             "state must be a JSON object")
            self.assertEqual(r.get_json()["code"], "bad_body")
            r = self.post("/api/workspace-state",
                          {"id": "default", "state": {}, "base": bad})
            self.assertEqual(r.status_code, 400, "base=%r" % (bad,))
            self.assertEqual(r.get_json()["error"],
                             "base must be a JSON object")
            self.assertEqual(r.get_json()["code"], "bad_body")
        for bad_id in ("", "   ", 3, None):
            r = self.post("/api/workspace-state",
                          {"id": bad_id, "state": {}, "base": {}})
            self.assertEqual(r.status_code, 400, "id=%r" % (bad_id,))
            self.assertEqual(r.get_json()["code"], "bad_body")
        r = self.post("/api/workspace-state",
                      {"id": "ghost", "state": {}, "base": {}})
        self.assertEqual(r.status_code, 404)
        self.assertEqual(r.get_json()["error"], "Unknown workspace")
        self.assertEqual(r.get_json()["code"], "unknown_workspace")
        # No refused body wrote anything.
        self.assertFalse(os.path.isfile(nb.STATE_FILE))

    def test_workspace_state_rejects_a_body_over_the_cap(self):
        big = "a" * (nb.WORKSPACE_STATE_MAX_BYTES + 1)
        r = self.post_state("default", {"blob": big}, {})
        self.assertEqual(r.status_code, 400)
        self.assertIn("state exceeds %d bytes" % nb.WORKSPACE_STATE_MAX_BYTES,
                      r.get_json()["error"])
        self.assertEqual(r.get_json()["code"], "state_too_large")
        self.assertFalse(os.path.isfile(nb.STATE_FILE))

    def test_workspace_state_accepts_a_body_at_the_cap(self):
        # The cap is on the encoded state alone; land just under it.
        payload = "a" * (nb.WORKSPACE_STATE_MAX_BYTES - 32)
        r = self.post_state("default", {"blob": payload}, {})
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))

    def test_workspace_state_write_failure_is_500(self):
        with mock.patch.object(nb, "atomic_write", side_effect=OSError("full")):
            r = self.post_state("default", {"a": 1}, {})
        self.assertEqual(r.status_code, 500)
        self.assertIn("Could not write workspace state",
                      r.get_json()["error"])
        self.assertEqual(r.get_json()["code"], "write_failed")


class TestConfigExamples(BaseTest):
    """config.template/: the copyable examples must load as they ship."""

    EXAMPLES = os.path.join(ROOT, "config.template")

    def test_ai_example_loads_and_keeps_its_doc_keys_across_a_save(self):
        shutil.copyfile(os.path.join(self.EXAMPLES, "ai.json.example"),
                        nb.AI_FILE)
        code, data = self.jget("/api/ai/config")
        self.assertEqual(code, 200, data)
        self.assertEqual([s["name"] for s in data["servers"]], ["local"])
        self.assertEqual([p["name"] for p in data["acps"]],
                         ["opencode", "my-wrapper"])
        # The hand-written command entry is file-owned, so its env never
        # reaches the browser even though the example documents it.
        self.assertFalse(data["acps"][1]["editable"])
        for profile in data["acps"]:
            self.assertNotIn("env", profile)
        # A prefs-only save keeps the prose keys, because the file is
        # rewritten from the stored document and not from the response.
        before = self.read_acp()
        r = self.post("/api/ai/config", {"servers": [], "default": ""})
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        disk = self.read_ai()
        self.assertIn("_comment", disk)
        self.assertIn("_fields", disk)
        self.assertEqual(disk["acp"], before)


class TestWorkspaceStateFile(WorkspaceTestBase):
    """config/state.json: the split, the quarantine, and the GET splice."""

    def config_with_state(self, states, revs):
        cfg = {"theme": "dark", "workspaceState": states,
               "workspaceStateRev": revs}
        self.write_config(cfg)

    def test_split_keeps_the_higher_rev_per_workspace(self):
        # A rollback build and a restored backup both write the maps into
        # config.json, so the split must not simply prefer the state file.
        self.config_with_state(
            {"default": {"lastFile": "old.md"},
             "b-0001": {"lastFile": "new.md"}},
            {"default": 2, "b-0001": 9})
        self.write_state({"default": {"lastFile": "state.md"}}, {"default": 5})
        self.run_startup_maintenance()
        self.assertEqual(self.stored_states(), {
            "default": {"lastFile": "state.md"},      # 5 > 2: state wins
            "b-0001": {"lastFile": "new.md"},         # 9 > 0: config wins
        })
        self.assertEqual(self.stored_revs(), {"default": 5, "b-0001": 9})
        self.assertNotIn("workspaceState", self.read_config_file())

    def test_split_is_idempotent_when_only_config_json_changed(self):
        self.config_with_state({"default": {"lastFile": "a.md"}}, {"default": 3})
        self.run_startup_maintenance()
        self.assertEqual(self.stored_states(),
                         {"default": {"lastFile": "a.md"}})
        state_stamp = self.file_stamp(nb.STATE_FILE)
        self.run_startup_maintenance()
        self.assertEqual(self.file_stamp(nb.STATE_FILE), state_stamp)
        self.assertNotIn("workspaceState", self.read_config_file())

    def test_a_corrupt_state_file_is_moved_aside_not_merged(self):
        self.config_with_state({"default": {"lastFile": "a.md"}}, {"default": 3})
        with open(nb.STATE_FILE, "w", encoding="utf-8") as f:
            f.write('{"version": 1, "states": [')
        self.run_startup_maintenance()
        aside = [name for name in os.listdir(nb.CONFIG_DIR)
                 if name.startswith("state.json.corrupt-")]
        self.assertEqual(len(aside), 1)
        with open(os.path.join(nb.CONFIG_DIR, aside[0]),
                  encoding="utf-8") as f:
            self.assertIn('"states": [', f.read())
        # The readable copy in config.json seeds the new file.
        self.assertEqual(self.stored_states(),
                         {"default": {"lastFile": "a.md"}})
        self.assertEqual(self.stored_revs(), {"default": 3})

    def test_a_rev_without_a_state_entry_is_dropped(self):
        # A hand-edited state.json can carry a rev for a workspace with no
        # entry; keeping it would let a client adopt an empty state at a
        # revision it never saw.
        self.write_state({"other": {"lastFile": "b.md"}},
                         {"other": 2, "ghost": 9})
        # The reader drops the orphan without writing: a GET must not fix a
        # hand-edited file, and a client must not see the phantom revision.
        self.assertEqual(nb._read_public_state()["revs"], {"other": 2})
        code, data = self.jget("/api/config")
        self.assertEqual(code, 200)
        self.assertEqual(data["workspaceStateRev"], {"other": 2})
        self.assertEqual(self.stored_revs(), {"other": 2, "ghost": 9})

    def test_a_future_version_is_quarantined_too(self):
        self.write_state({"default": {"lastFile": "a.md"}})
        data = self.read_state_file()
        data["version"] = nb.STATE_VERSION + 1
        with open(nb.STATE_FILE, "w", encoding="utf-8") as f:
            json.dump(data, f)
        self.assertTrue(nb._quarantine_bad_state_file())
        # The old file is preserved for a downgrade and the server starts empty.
        self.assertEqual(self.stored_states(), {})

    def test_a_bad_state_file_makes_writes_refuse_and_reads_degrade(self):
        self.write_state()
        with open(nb.STATE_FILE, "w", encoding="utf-8") as f:
            f.write("[]")
        r = self.post("/api/workspace-state",
                      {"id": "default", "state": {"a": 1}, "base": {}})
        self.assertEqual(r.status_code, 500)
        self.assertEqual(r.get_json()["code"], "write_failed")
        self.assertIn("Could not write workspace state",
                      r.get_json()["error"])
        # Reads answer the documented empty shape instead of 500.
        code, data = self.jget("/api/config")
        self.assertEqual(code, 200)
        self.assertEqual(data["workspaceState"], {})
        r = self.client.get("/api/workspace-state?id=default")
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.get_json(), {"ok": True, "id": "default", "rev": 0,
                                        "state": {}})

    def test_get_config_splices_the_state_file_and_the_poll_304s(self):
        # The page boots from one response and polls the state route; the
        # splice is what lets app.js keep its single-payload boot.
        state = {"lastFile": "a.md", "openFiles": ["a.md"]}
        r = self.post("/api/workspace-state",
                      {"id": "default", "state": state, "base": {}})
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        code, data = self.jget("/api/config")
        self.assertEqual(code, 200)
        self.assertEqual(data["workspaceState"], {"default": state})
        self.assertEqual(data["workspaceStateRev"], {"default": 1})
        r = self.client.get("/api/workspace-state?id=default&rev=1")
        self.assertEqual(r.status_code, 304)

    def test_the_prefs_post_cannot_create_the_state_file(self):
        self.post("/api/config", {"theme": "dark",
                                  "workspaceState": {"default": {"x": 1}},
                                  "workspaceStateRev": {"default": 9}})
        self.assertFalse(os.path.isfile(nb.STATE_FILE))


class TestWorkspaceStateMerge(BaseTest):
    """The cross-device merge primitives, and the route cases they change.

    docs/architecture/sessions.md §17.2: `_merge_workspace_state` answers a
    stale write instead of rejecting it, so every rule below is a behaviour
    a conflict status used to hide. docs/architecture/tab-tags.md §5.4 is
    the same for the two tag maps.
    """

    TAGS = {"notes/ledger.md": "finance", "inbox/idea.md": "someday"}
    COLORS = {"finance": "green", "someday": "purple"}

    def session(self, sid, name, files, active=None):
        return {"id": sid, "name": name, "openFiles": list(files),
                "activeFile": active}

    def state(self, sessions, active="main", **extra):
        out = {"sessions": sessions, "activeSessionId": active}
        out.update(extra)
        return out

    def tag_state(self, tags=None, colors=None):
        return {"tabTags": dict(self.TAGS if tags is None else tags),
                "tagColors": dict(self.COLORS if colors is None else colors)}

    def post_state(self, state, base):
        return self.post("/api/workspace-state", {
            "id": nb.WORKSPACE_DEFAULT_ID, "state": state, "base": base,
        })

    def merge(self, current, base, incoming):
        return nb._merge_workspace_state(current, base, incoming)

    def test_session_key_ignores_the_per_session_active_file(self):
        one = {"id": "main", "name": "Main", "openFiles": ["a.md"],
               "activeFile": "a.md"}
        other = {"id": "main", "name": "Main", "openFiles": ["a.md"],
                 "activeFile": "b.md"}
        self.assertEqual(nb._session_key(one), nb._session_key(other))
        # The name and the open list are what count.
        self.assertNotEqual(nb._session_key(one),
                            nb._session_key(dict(one, name="Renamed")))
        self.assertNotEqual(nb._session_key(one),
                            nb._session_key(dict(one, openFiles=[])))

    def test_session_key_treats_a_non_list_open_files_as_empty(self):
        self.assertEqual(nb._session_key({"name": "N", "openFiles": "a.md"}),
                         ("N", ()))
        self.assertEqual(nb._session_key({"name": "N", "openFiles": None}),
                         ("N", ()))
        self.assertEqual(nb._session_key({}), (None, ()))

    def test_two_clients_changing_different_sessions_keep_both(self):
        main = self.session("main", "Main", ["a.md"])
        reading = self.session("reading", "Reading", ["b.md"])
        base = self.state([main, reading])
        current = self.state([self.session("main", "Main", ["a.md", "c.md"]),
                              reading])
        # The client adds a tab to `reading` only.
        incoming = self.state([main,
                               self.session("reading", "Reading",
                                            ["b.md", "d.md"])])
        out = self.merge(current, base, incoming)
        self.assertEqual([s["id"] for s in out["sessions"]],
                         ["main", "reading"])
        self.assertEqual(out["sessions"][0]["openFiles"], ["a.md", "c.md"])
        self.assertEqual(out["sessions"][1]["openFiles"], ["b.md", "d.md"])

    def test_a_same_session_edit_takes_the_client_copy(self):
        base = self.state([self.session("main", "Main", ["a.md"])])
        current = self.state([self.session("main", "Main", ["a.md", "c.md"])])
        incoming = self.state([self.session("main", "Main", ["a.md", "x.md"])])
        out = self.merge(current, base, incoming)
        self.assertEqual(out["sessions"][0]["openFiles"], ["a.md", "x.md"])

    def test_a_session_the_client_did_not_touch_takes_the_server_copy(self):
        base = self.state([self.session("main", "Main", ["a.md"])])
        current = self.state([self.session("main", "Main", ["a.md", "c.md"])])
        incoming = self.state([self.session("main", "Main", ["a.md"])])
        self.assertEqual(self.merge(current, base, incoming)["sessions"][0],
                         current["sessions"][0])

    def test_a_delete_of_an_untouched_session_applies(self):
        main = self.session("main", "Main", ["a.md"])
        reading = self.session("reading", "Reading", ["b.md"])
        base = self.state([main, reading])
        current = base
        out = self.merge(current, base, self.state([main]))
        self.assertEqual([s["id"] for s in out["sessions"]], ["main"])

    def test_a_delete_of_a_session_the_server_changed_is_resurrected(self):
        main = self.session("main", "Main", ["a.md"])
        reading = self.session("reading", "Reading", ["b.md"])
        base = self.state([main, reading])
        current = self.state([main,
                              self.session("reading", "Reading",
                                           ["b.md", "d.md"])])
        out = self.merge(current, base, self.state([main]))
        self.assertEqual([s["id"] for s in out["sessions"]],
                         ["main", "reading"])
        self.assertEqual(out["sessions"][1]["openFiles"], ["b.md", "d.md"])

    def test_a_session_added_by_either_side_survives(self):
        main = self.session("main", "Main", ["a.md"])
        base = self.state([main])
        extra = self.session("extra", "Extra", ["c.md"])
        # Added by the client.
        out = self.merge(base, base, self.state([main, extra]))
        self.assertEqual([s["id"] for s in out["sessions"]],
                         ["main", "extra"])
        # Added by a peer after the client's base: the client never saw it.
        out = self.merge(self.state([main, extra]), base, base)
        self.assertEqual([s["id"] for s in out["sessions"]],
                         ["main", "extra"])
        self.assertEqual(out["sessions"][1]["openFiles"], ["c.md"])

    def test_an_active_file_move_is_never_a_change(self):
        base = self.state([self.session("main", "Main",
                                        ["a.md", "b.md"], "a.md")])
        # A peer clicked the other tab: same name, same list.
        current = self.state([self.session("main", "Main",
                                           ["a.md", "b.md"], "b.md")])
        incoming = self.state([self.session("main", "Main",
                                            ["a.md", "b.md"], "a.md")])
        out = self.merge(current, base, incoming)
        self.assertEqual(out["sessions"][0]["activeFile"], "b.md")
        # The same move plus a real edit does take the client's copy.
        incoming = self.state([self.session("main", "Main",
                                            ["a.md", "b.md", "c.md"], "c.md")])
        out = self.merge(current, base, incoming)
        self.assertEqual(out["sessions"][0]["openFiles"],
                         ["a.md", "b.md", "c.md"])
        self.assertEqual(out["sessions"][0]["activeFile"], "c.md")

    def test_the_merged_order_is_incoming_then_resurrected_then_peer_only(self):

        def s(sid, name=None):
            return self.session(sid, name or sid.title(), [sid + ".md"])
        base = self.state([s("a"), s("b")])
        # The client adds `x` and deletes `b`; meanwhile the server edited
        # `b` (resurrected) and a peer added `d` (peer-only).
        current = self.state([s("a"), s("b", "B2"), s("d")])
        incoming = self.state([s("x"), s("a")])
        out = self.merge(current, base, incoming)
        self.assertEqual([x["id"] for x in out["sessions"]],
                         ["x", "a", "b", "d"])
        self.assertEqual(out["sessions"][2]["name"], "B2")

    def test_list_fields_keep_the_server_copy_when_the_client_did_not_touch_them(self):
        base = {"pinnedFiles": ["old.md"], "bookmarks": ["b.md"],
                "recentFiles": ["r.md"], "pinnedFolders": ["notes"]}
        current = {"pinnedFiles": ["peer.md"], "bookmarks": ["b2.md"],
                   "recentFiles": ["r2.md"], "pinnedFolders": ["peer-folder"]}
        incoming = {"pinnedFiles": ["mine.md"], "bookmarks": ["b.md"],
                    "recentFiles": ["r.md"], "pinnedFolders": ["notes"]}
        out = self.merge(current, base, incoming)
        self.assertEqual(out["pinnedFiles"], ["mine.md"])       # touched
        self.assertEqual(out["bookmarks"], ["b2.md"])           # untouched
        self.assertEqual(out["recentFiles"], ["r2.md"])
        self.assertEqual(out["pinnedFolders"], ["peer-folder"])
        # A list the client dropped outright still differs from its base.
        out = self.merge(current, base, {"bookmarks": []})
        self.assertEqual(out["bookmarks"], [])
        # Scalars and the device hints take the client's copy.
        out = self.merge(dict(current, activeFile="peer.md", theme="dark"),
                         dict(base, activeFile="peer.md"),
                         {"activeFile": "mine.md", "lastFile": "mine.md"})
        self.assertEqual(out["activeFile"], "mine.md")
        self.assertEqual(out["lastFile"], "mine.md")
        self.assertEqual(out["theme"], "dark")

    def test_a_matching_base_keeps_the_maps_the_client_omitted(self):
        # §5.1: `base == stored` is not a verbatim store any more, so a page
        # that carries no tag map keeps the server's copy instead of wiping
        # every device's tags.
        first = self.post_state(self.tag_state(), {})
        self.assertEqual(first.status_code, 200, first.get_data(as_text=True))
        stored = first.get_json()["state"]
        r = self.post_state({"lastFile": "a.md"}, stored)
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        state = r.get_json()["state"]
        self.assertEqual(state["lastFile"], "a.md")
        self.assertEqual(state["tabTags"], self.TAGS)
        self.assertEqual(state["tagColors"], self.COLORS)

    def test_a_map_the_client_does_not_send_keeps_the_server_copy(self):
        current = self.tag_state()
        out = self.merge(current, current, {"lastFile": "a.md"})
        self.assertEqual(list(out["tabTags"]),
                         ["notes/ledger.md", "inbox/idea.md"])
        self.assertEqual(out["tagColors"], self.COLORS)

    def test_a_base_without_the_map_unions_instead_of_deleting(self):
        # An upgrade or an unknown provenance adds and never deletes.
        current = self.tag_state()
        incoming = self.tag_state({"new.md": "someday"})
        out = self.merge(current, {}, incoming)
        self.assertEqual(list(out["tabTags"]),
                         ["notes/ledger.md", "inbox/idea.md", "new.md"])

    def test_a_peer_added_path_survives_an_untouched_map(self):
        base = self.tag_state()
        peer = self.tag_state({"notes/ledger.md": "finance",
                               "inbox/idea.md": "someday",
                               "peer.md": "finance"})
        self.assertEqual(self.merge(peer, base, base)["tabTags"],
                         peer["tabTags"])

    def test_a_peer_deleted_path_stays_deleted(self):
        base = self.tag_state()
        peer = self.tag_state({"notes/ledger.md": "finance"})
        self.assertEqual(self.merge(peer, base, base)["tabTags"],
                         {"notes/ledger.md": "finance"})

    def test_two_devices_changing_the_same_path_take_the_incoming_value(self):
        colors = {"one": "green", "two": "blue", "three": "red"}
        base = {"tabTags": {"a.md": "one"}, "tagColors": colors}
        current = {"tabTags": {"a.md": "two"}, "tagColors": colors}
        incoming = {"tabTags": {"a.md": "three"}, "tagColors": colors}
        out = self.merge(current, base, incoming)
        self.assertEqual(out["tabTags"], {"a.md": "three"})

    def test_a_client_delete_of_a_path_applies(self):
        base = self.tag_state()
        incoming = self.tag_state({"inbox/idea.md": "someday"})
        self.assertEqual(self.merge(base, base, incoming)["tabTags"],
                         {"inbox/idea.md": "someday"})

    def test_non_string_keys_and_values_are_dropped(self):
        current = {"tabTags": {"a.md": "start", 5: "start", "b.md": 7},
                   "tagColors": {"start": "blue", "junk": 7}}
        out = self.merge(current, current, current)
        self.assertEqual(out["tabTags"], {"a.md": "start"})
        self.assertEqual(out["tagColors"], {"start": "blue"})
        # Junk on the client's side is ignored, so it neither adds a path
        # nor overwrites the one the server holds.
        out = self.merge(current, {}, {"tabTags": {"a.md": 3,
                                                   "c.md": "start"}})
        self.assertEqual(out["tabTags"], {"a.md": "start", "c.md": "start"})

    def test_a_non_dict_map_keeps_the_current_maps_and_the_write_succeeds(self):
        # A non-dict `incoming` is malformed or third-party data, not a client
        # that deleted every tag, so it reads as "not sent" and the server's
        # maps survive whole. A non-dict `base` is unknown provenance.
        for bad in ([], "x", 3, None, True):
            current = self.tag_state()
            out = self.merge(current, current,
                             {"tabTags": bad, "tagColors": bad})
            self.assertEqual(out["tabTags"], self.TAGS)
            self.assertEqual(out["tagColors"], self.COLORS)
            out = self.merge(current, {"tabTags": bad, "tagColors": bad},
                             {"tabTags": bad, "tagColors": bad})
            self.assertEqual(out["tabTags"], self.TAGS)
            self.assertEqual(out["tagColors"], self.COLORS)
        first = self.post_state(self.tag_state(), {})
        self.assertEqual(first.status_code, 200, first.get_data(as_text=True))
        r = self.post_state({"tabTags": [], "tagColors": "x"},
                            first.get_json()["state"])
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        self.assertEqual(r.get_json()["state"]["tabTags"], self.TAGS)
        self.assertEqual(r.get_json()["state"]["tagColors"], self.COLORS)

    def test_a_tag_deleted_on_one_side_is_never_left_assigned(self):
        # The maps merge independently: the client deleted the tag while a
        # peer assigned it to a new path, so the merged state carries an
        # assignment with no definition (§5.3).
        base = self.tag_state()
        current = {"tabTags": {"inbox/idea.md": "someday"},
                   "tagColors": {"someday": "purple"}}
        peer = self.tag_state({"notes/ledger.md": "finance",
                               "inbox/idea.md": "someday",
                               "new.md": "finance"})
        merged = self.merge(current, base, peer)
        self.assertEqual(merged["tabTags"]["new.md"], "finance")
        stored = nb._reconcile_tags(merged)
        self.assertEqual(stored["tagColors"], {"someday": "purple"})
        self.assertEqual(stored["tabTags"], {"inbox/idea.md": "someday"})
        # The route reconciles the same way before it stores.
        first = self.post_state(current, {})
        self.assertEqual(first.status_code, 200, first.get_data(as_text=True))
        r = self.post_state(peer, base)
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        self.assertEqual(r.get_json()["state"]["tagColors"],
                         {"someday": "purple"})
        self.assertEqual(r.get_json()["state"]["tabTags"],
                         {"inbox/idea.md": "someday"})

    def test_two_spellings_of_one_tag_collapse_to_the_first(self):
        # The maps merge per path, so two devices can create the same tag
        # independently and the merge keeps both spellings. Case-insensitively
        # they are one tag, and the client's resolve() only ever addresses the
        # first, so one definition survives and both assignments are
        # retargeted onto it.
        base = {"tabTags": {}, "tagColors": {}}
        current = {"tabTags": {"a.md": "finance"},
                   "tagColors": {"finance": "green"}}
        incoming = {"tabTags": {"b.md": "Finance"},
                    "tagColors": {"Finance": "blue"}}
        merged = self.merge(current, base, incoming)
        self.assertEqual(merged["tagColors"],
                         {"finance": "green", "Finance": "blue"})
        self.assertEqual(merged["tabTags"],
                         {"a.md": "finance", "b.md": "Finance"})
        stored = nb._reconcile_tags(merged)
        self.assertEqual(stored["tagColors"], {"finance": "green"})
        self.assertEqual(stored["tabTags"],
                         {"a.md": "finance", "b.md": "finance"})

    def test_a_custom_colour_wins_over_a_preset_for_the_same_name(self):
        # §2 rule 1 of docs/ui/tag-colours.md: one definition per name across
        # both maps, custom winning. The maps merge independently, so one
        # device can hold the preset while the other holds the custom colour;
        # the reconcile drops the stale preset entry, so `Current` has one
        # source.
        state = {"tabTags": {"a.md": "finance"},
                 "tagColors": {"finance": "green"},
                 "tagCustom": {"finance": "#123456"}}
        stored = nb._reconcile_tags(state)
        self.assertEqual(stored["tagCustom"], {"finance": "#123456"})
        self.assertEqual(stored["tagColors"], {})
        self.assertEqual(stored["tabTags"], {"a.md": "finance"})

    def test_a_malformed_colour_is_dropped_and_the_preset_survives(self):
        # §2 rule 6: validation is format-only. A hand-edited colour is dropped
        # by the next write's reconcile; a valid preset for the same name
        # survives, so the tag stays a preset and its assignment is kept. A
        # name with neither a valid id nor a valid colour loses everything.
        state = {"tabTags": {"a.md": "finance", "b.md": "ghost"},
                 "tagColors": {"finance": "green"},
                 "tagCustom": {"finance": "#zzzzzz",
                               "ghost": "not-a-colour"}}
        stored = nb._reconcile_tags(state)
        self.assertEqual(stored["tagColors"], {"finance": "green"})
        self.assertEqual(stored["tagCustom"], {})
        self.assertEqual(stored["tabTags"], {"a.md": "finance"})

    def test_a_stored_pair_migrates_to_its_first_value(self):
        # The earlier build stored `#dark:#light`; one colour now serves both
        # themes, so the write that first touches the entry normalises it and
        # removes the pair form. A malformed pair is not repaired, only dropped.
        state = {"tagColors": {},
                 "tagCustom": {"board": "#123456:#abcdef",
                               "bad": "#123456:#zzzzz"}}
        stored = nb._reconcile_tags(state)
        self.assertEqual(stored["tagCustom"], {"board": "#123456"})

    def test_a_custom_only_definition_survives_with_its_assignments(self):
        # §2 rule 4: a custom tag is a definition even with no assignment, so
        # the reconcile must not demand a preset entry behind it. The colour is
        # stored whole and every assignment naming it is kept.
        state = {"tabTags": {"notes/board.md": "board"},
                 "tagColors": {},
                 "tagCustom": {"board": "#123456"}}
        stored = nb._reconcile_tags(state)
        self.assertEqual(stored["tagCustom"], {"board": "#123456"})
        self.assertEqual(stored["tagColors"], {})
        self.assertEqual(stored["tabTags"], {"notes/board.md": "board"})
        # The same definition with no assignment behind it is still a tag.
        stored = nb._reconcile_tags(
            {"tagColors": {}, "tagCustom": {"board": "#123456"}})
        self.assertEqual(stored["tagCustom"], {"board": "#123456"})
        self.assertNotIn("tabTags", stored)

    def test_case_folded_names_collapse_across_both_maps(self):
        # §2 rule 1 with the spelling split across the maps: `finance` and
        # `Finance` cannot be two tags, so the preset spelling is the identity,
        # the colour attaches to it, and the stale preset colour goes.
        state = {"tabTags": {"a.md": "Finance", "b.md": "board"},
                 "tagColors": {"Finance": "green"},
                 "tagCustom": {"finance": "#111111",
                               "BOARD": "#333333"}}
        stored = nb._reconcile_tags(state)
        self.assertEqual(stored["tagColors"], {})
        self.assertEqual(stored["tagCustom"],
                         {"Finance": "#111111", "BOARD": "#333333"})
        # Both assignments keep the one surviving spelling of their name.
        self.assertEqual(stored["tabTags"],
                         {"a.md": "Finance", "b.md": "BOARD"})
        # A second spelling of one custom name is the same tag, so the first
        # stored colour is the only definition.
        stored = nb._reconcile_tags(
            {"tagCustom": {"board": "#111111",
                           "BOARD": "#333333"}})
        self.assertEqual(stored["tagCustom"], {"board": "#111111"})

    def test_a_merged_result_over_the_cap_is_400(self):
        # Each body fits on its own; an unknown provenance base unions, so
        # only the merged size can catch the overflow.
        long_a = "a" * (nb.WORKSPACE_STATE_MAX_BYTES // 3)
        long_b = "b" * (nb.WORKSPACE_STATE_MAX_BYTES // 3)
        first = self.post_state(self.tag_state({"a.md": long_a},
                                               {long_a: "blue"}), {})
        self.assertEqual(first.status_code, 200, first.get_data(as_text=True))
        r = self.post_state(self.tag_state({"b.md": long_b},
                                           {long_b: "red"}), {})
        self.assertEqual(r.status_code, 400, r.get_data(as_text=True))
        self.assertEqual(r.get_json()["code"], "state_too_large")
        self.assertIn("exceeds %d bytes" % nb.WORKSPACE_STATE_MAX_BYTES,
                      r.get_json()["error"])
        # Nothing was written: the entry and its rev are as they were.
        got = self.client.get("/api/workspace-state?id="
                              + nb.WORKSPACE_DEFAULT_ID).get_json()
        self.assertEqual(got["rev"], 1)
        self.assertEqual(got["state"], first.get_json()["state"])

    def test_the_merged_order_is_current_then_new_incoming_keys(self):
        base = {"tabTags": {"z.md": "start", "a.md": "start"},
                "tagColors": {"start": "slate"}}
        current = {"tabTags": {"m.md": "start", "a.md": "start"},
                   "tagColors": {"start": "slate"}}
        incoming = {"tabTags": {"b.md": "start", "z.md": "start",
                                "a.md": "start"},
                    "tagColors": {"start": "slate"}}
        out = self.merge(current, base, incoming)
        # `z.md` was deleted on the server and left alone here, so it stays
        # gone; the rest keeps the server's order, then the client's new path.
        self.assertEqual(list(out["tabTags"]), ["m.md", "a.md", "b.md"])

    def test_a_replay_is_idempotent(self):
        state = self.state([self.session("main", "Main", ["a.md"])],
                           activeFile="a.md",
                           pinnedFiles=["Welcome.md"], bookmarks=["a.md"],
                           recentFiles=["a.md"], pinnedFolders=["notes"])
        self.assertEqual(self.merge(state, state, state), state)
        # The route-level replay is asserted in TestWorkspaceStateSync. A
        # state missing the four list fields keeps missing them: a write
        # never invents a key the server does not hold.
        partial = self.state([self.session("main", "Main", ["a.md"])])
        out = self.merge(partial, partial, partial)
        for key in ("bookmarks", "pinnedFiles", "recentFiles",
                    "pinnedFolders"):
            self.assertNotIn(key, out)
        self.assertEqual(out["sessions"], partial["sessions"])

    def test_non_dict_inputs_never_raise(self):
        for current, base, incoming in (
            (None, None, None),
            ([], [], []),
            ("x", 3, "y"),
            ({"sessions": [None, 3, "x"]}, {}, {}),
        ):
            out = self.merge(current, base, incoming)
            self.assertIsInstance(out, dict)
            self.assertEqual(out.get("sessions", []), [])

    def test_a_non_list_sessions_value_never_raises(self):
        # DEFECT (app.py:1595-1599, :1614): `_merge_sessions` iterates
        # `current/base/incoming.get("sessions") or []`, so a truthy non-list
        # raises TypeError. Both `base` and the stored entry are
        # client/hand-editable, so a POST with base {"sessions": 5} is a 500.
        for current, base, incoming in (
            ({"sessions": 5}, {}, {}),
            ({}, {"sessions": 5}, {}),
            ({}, {}, {"sessions": 5}),
            ({"sessions": "not-a-list"}, {}, {}),
        ):
            out = self.merge(current, base, incoming)
            self.assertIsInstance(out, dict)
            self.assertEqual(out.get("sessions", []), [])

    def test_unusable_session_entries_are_dropped(self):
        main = self.session("main", "Main", ["a.md"])
        junk = [None, "x", {"name": "no id"}, {"id": ""}, {"id": 3}]
        base = {"sessions": junk + [main]}
        # The junk is neither stored nor resurrected; the usable entry is.
        out = self.merge(base, base, base)
        self.assertEqual([s["id"] for s in out["sessions"]], ["main"])

    def test_a_duplicate_session_id_yields_one_entry(self):
        # DEFECT (app.py:1599-1600): the output loop walks the raw incoming
        # list while `inc` is keyed by id, so a duplicate id is appended once
        # per occurrence even though the merge is "per session, by id".
        first = self.session("main", "First", ["a.md"])
        second = self.session("main", "Second", ["b.md"])
        out = self.merge({"sessions": []}, {"sessions": []},
                         {"sessions": [first, second]})
        self.assertEqual([s["id"] for s in out["sessions"]], ["main"])
        self.assertEqual(out["sessions"][0]["name"], "Second")

    def test_workspace_state_rev_reads_a_valid_entry(self):
        revs = {"default": 7, "other": 0}
        self.assertEqual(nb._workspace_state_rev(revs, "default"), 7)
        self.assertEqual(nb._workspace_state_rev(revs, "other"), 0)
        self.assertEqual(nb._workspace_state_rev(revs, "missing"), 0)

    def test_workspace_state_rev_defaults_to_zero_for_unusable_values(self):
        for revs in (None, [], "x",
                     {"default": None}, {"default": "3"}, {"default": -1},
                     {"default": True}, {"default": 1.5}, {}):
            self.assertEqual(
                nb._workspace_state_rev(revs, "default"), 0, revs)
        for wid in (None, 5):
            self.assertEqual(
                nb._workspace_state_rev({"default": 2}, wid), 0)
        self.assertEqual(nb._workspace_state_rev({"default": 2}, "default"), 2)


class TestWorkspaceStateSync(WorkspaceTestBase):
    """The versioned read/write pair: GET, POST, merge, rev and permissions.

    docs/architecture/sessions.md §17.2 and the rows in
    docs/testing/backend.md ("TestWorkspaceStateSync").
    """

    def setUp(self):
        super().setUp()
        self.wid = nb.WORKSPACE_DEFAULT_ID

    def session(self, sid, name, files, active=None):
        return {"id": sid, "name": name, "openFiles": list(files),
                "activeFile": active}

    def post_state(self, state, base, wid=None):
        return self.post("/api/workspace-state", {
            "id": wid or self.wid, "state": state, "base": base,
        })

    def get_state(self, wid=None, rev=None):
        url = "/api/workspace-state?id=" + (wid or self.wid)
        if rev is not None:
            url += "&rev=" + str(rev)
        return self.client.get(url)

    def stored(self, wid=None):
        entry = self.stored_states()
        return entry.get(wid or self.wid) or {}

    def stored_rev(self, wid=None):
        return self.stored_revs().get(wid or self.wid)

    def seed(self, state, rev=1):
        """Write one workspace's state + rev into config/state.json."""
        states = self.stored_states()
        states[self.wid] = state
        revs = self.stored_revs()
        revs[self.wid] = rev
        self.write_state(states, revs)

    def test_get_round_trips_the_state_and_its_rev(self):
        state = {"sessions": [self.session("main", "Main", ["a.md"])],
                 "activeSessionId": "main", "pinnedFiles": ["Welcome.md"]}
        self.assertEqual(self.post_state(state, {}).status_code, 200)
        r = self.get_state()
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        self.assertEqual(r.get_json(), {
            "ok": True, "id": self.wid, "rev": 1, "state": state,
        })

    def test_get_answers_empty_state_and_zero_rev_for_an_unwritten_entry(self):
        r = self.get_state()
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.get_json(), {
            "ok": True, "id": self.wid, "rev": 0, "state": {},
        })
        # A registered workspace with no state answers the same way, and the
        # read wrote nothing (state.json is never created by a GET).
        ws = self.register("B", self.make_root())
        self.assertFalse(os.path.isfile(nb.STATE_FILE))
        r = self.get_state(ws["id"])
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.get_json(), {
            "ok": True, "id": ws["id"], "rev": 0, "state": {},
        })
        self.assertFalse(os.path.isfile(nb.STATE_FILE))

    def test_get_with_an_equal_rev_is_a_304_with_no_body(self):
        self.post_state({"lastFile": "a.md"}, {})
        r = self.get_state(rev=1)
        self.assertEqual(r.status_code, 304)
        self.assertEqual(r.data, b"")

    def test_get_with_a_different_rev_answers_the_body(self):
        self.post_state({"lastFile": "a.md"}, {})
        for rev in (0, 2, 99):
            r = self.get_state(rev=rev)
            self.assertEqual(r.status_code, 200, "rev=%d" % rev)
            self.assertEqual(r.get_json()["state"], {"lastFile": "a.md"})
        # An unparseable conditional falls through to the full body instead
        # of 500ing.
        r = self.client.get(
            "/api/workspace-state?id=%s&rev=abc" % self.wid)
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.get_json()["rev"], 1)

    def test_get_without_an_id_is_400_bad_body(self):
        for url in ("/api/workspace-state",
                    "/api/workspace-state?id=",
                    "/api/workspace-state?id=%20%20"):
            r = self.client.get(url)
            self.assertEqual(r.status_code, 400, url)
            self.assertEqual(r.get_json()["code"], "bad_body", url)

    def test_get_of_an_unknown_workspace_is_404(self):
        r = self.get_state("ghost")
        self.assertEqual(r.status_code, 404)
        self.assertEqual(r.get_json()["code"], "unknown_workspace")

    def test_a_matching_base_makes_the_merge_an_identity(self):
        # §5.1 of docs/architecture/tab-tags.md: there is no verbatim store.
        # A matching base still merges, which is an identity for every key
        # the client sent and keeps the server's copy of a key it omitted.
        session = self.session("main", "Main", ["README.md"])
        stored = {"lastFile": "a.md", "sessions": [session],
                  "activeSessionId": "main",
                  "openFiles": ["README.md"],
                  "tabTags": {"README.md": "start"},
                  "tagColors": {"start": "blue"}}
        self.seed(dict(stored), rev=5)
        # A page that predates the tag maps and sends neither.
        state = {"lastFile": "b.md", "sessions": [session],
                 "activeSessionId": "main", "openFiles": ["b.md"]}
        r = self.post_state(state, stored)
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        body = r.get_json()
        self.assertEqual(body["rev"], 6)
        merged = body["state"]
        self.assertEqual(merged["lastFile"], "b.md")
        self.assertEqual(merged["openFiles"], ["b.md"])
        self.assertEqual(merged["sessions"], [session])
        self.assertEqual(merged["tabTags"], stored["tabTags"])
        self.assertEqual(merged["tagColors"], stored["tagColors"])
        self.assertEqual(self.stored(), merged)
        self.assertEqual(self.stored_rev(), 6)

    def test_a_post_omitting_tag_custom_returns_the_stored_map_intact(self):
        # AC6 of docs/ui/tag-colours.md: an old client never sends `tagCustom`,
        # and `_merge_map` keeps the server's copy whole when the key is
        # absent, so a stale tab cannot delete a custom tag even when it moves
        # or deletes a note.
        stored = {"sessions": [], "activeSessionId": "main",
                  "tabTags": {"notes/board.md": "board"},
                  "tagColors": {}, "tagCustom": {"board": "#123456"}}
        self.seed(dict(stored), rev=3)
        stale = {"tabTags": {"notes/board.md": "board",
                             "notes/x.md": "board"},
                 "tagColors": {}}
        r = self.post_state(stale, stored)
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        state = r.get_json()["state"]
        self.assertEqual(state["tagCustom"], {"board": "#123456"})
        self.assertEqual(state["tabTags"],
                         {"notes/board.md": "board", "notes/x.md": "board"})
        self.assertEqual(self.stored()["tagCustom"],
                         {"board": "#123456"})

    def test_tag_custom_round_trips_through_the_config_splice(self):
        # The three maps travel inside `workspaceState`, which GET /api/config
        # splices in from state.json, so a reloading page boots with the pair
        # already installed (tag-colours.md §2 rule 8).
        state = {"tabTags": {"notes/board.md": "board"},
                 "tagColors": {"finance": "teal"},
                 "tagCustom": {"board": "#123456"}}
        self.assertEqual(self.post_state(state, {}).status_code, 200)
        r = self.client.get("/api/config")
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        body = r.get_json()
        self.assertEqual(body["workspaceState"][self.wid], state)
        self.assertEqual(body["workspaceStateRev"][self.wid], 1)

    def test_two_clients_changing_different_sessions_both_survive(self):
        base = {"sessions": [self.session("main", "Main", ["a.md"]),
                             self.session("reading", "Reading", ["b.md"])],
                "activeSessionId": "main"}
        self.seed(base, rev=1)
        # Client A adds a tab to `main`.
        a_state = dict(base, sessions=[
            self.session("main", "Main", ["a.md", "c.md"]),
            self.session("reading", "Reading", ["b.md"]),
        ])
        r = self.post_state(a_state, base)
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        self.assertEqual(r.get_json()["rev"], 2)
        # Client B, still on the shared base, adds a tab to `reading`.
        b_state = dict(base, sessions=[
            self.session("main", "Main", ["a.md"]),
            self.session("reading", "Reading", ["b.md", "d.md"]),
        ])
        r = self.post_state(b_state, base)
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        self.assertEqual(r.get_json()["rev"], 3)
        # Both changes survive, and the response is what the server holds.
        merged = r.get_json()["state"]
        self.assertEqual([s["openFiles"] for s in merged["sessions"]],
                         [["a.md", "c.md"], ["b.md", "d.md"]])
        self.assertEqual(self.stored(), merged)

    def test_a_same_session_edit_takes_the_clients_copy(self):
        base = {"sessions": [self.session("main", "Main", ["a.md"])],
                "activeSessionId": "main"}
        self.seed(base, rev=1)
        peer = dict(base, sessions=[
            self.session("main", "Main", ["a.md", "peer.md"])])
        self.assertEqual(self.post_state(peer, base).status_code, 200)
        mine = dict(base, sessions=[
            self.session("main", "Main", ["a.md", "mine.md"])])
        r = self.post_state(mine, base)
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        self.assertEqual(
            r.get_json()["state"]["sessions"][0]["openFiles"],
            ["a.md", "mine.md"])
        self.assertEqual(
            self.stored()["sessions"][0]["openFiles"], ["a.md", "mine.md"])

    def test_a_client_delete_of_an_untouched_session_applies(self):
        main = self.session("main", "Main", ["a.md"])
        reading = self.session("reading", "Reading", ["b.md"])
        base = {"sessions": [main, reading], "activeSessionId": "main"}
        self.seed(base, rev=1)
        # A peer changes `main`, so the delete goes through the merge.
        self.post_state(dict(base, sessions=[
            self.session("main", "Main", ["a.md", "c.md"]), reading]), base)
        r = self.post_state({"sessions": [main], "activeSessionId": "main"},
                            base)
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        self.assertEqual([s["id"] for s in self.stored()["sessions"]],
                         ["main"])
        # The peer's tab in `main` survived the client's untouched copy.
        self.assertEqual(self.stored()["sessions"][0]["openFiles"],
                         ["a.md", "c.md"])

    def test_a_delete_of_a_session_the_server_changed_is_resurrected(self):
        main = self.session("main", "Main", ["a.md"])
        reading = self.session("reading", "Reading", ["b.md"])
        base = {"sessions": [main, reading], "activeSessionId": "main"}
        self.seed(base, rev=1)
        self.post_state(dict(base, sessions=[
            main, self.session("reading", "Reading", ["b.md", "d.md"])]),
            base)
        r = self.post_state({"sessions": [main], "activeSessionId": "main"},
                            base)
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        stored = self.stored()
        self.assertEqual([s["id"] for s in stored["sessions"]],
                         ["main", "reading"])
        self.assertEqual(stored["sessions"][1]["openFiles"], ["b.md", "d.md"])

    def test_a_session_added_by_either_side_survives(self):
        main = self.session("main", "Main", ["a.md"])
        base = {"sessions": [main], "activeSessionId": "main"}
        self.seed(base, rev=1)
        extra = self.session("extra", "Extra", ["c.md"])
        # Added by this client, from its base.
        r = self.post_state(
            dict(base, sessions=[main, extra]), base)
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        self.assertIn("extra", [s["id"] for s in self.stored()["sessions"]])
        # A second client that never saw `extra` keeps it.
        second_base = dict(base, sessions=[main, extra])
        r = self.post_state(second_base, base)
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        ids = [s["id"] for s in self.stored()["sessions"]]
        self.assertEqual(ids, ["main", "extra"])

    def test_a_per_session_active_file_is_not_merged(self):
        # The per-session activeFile is a hint, not shared state, so a tab
        # click stays on the device that made it. A client that left the
        # name and the list alone cannot move the stored tab, and a later
        # write from the older base cannot revert a click either.
        stored_active = "a.md"
        base = {"sessions": [self.session("main", "Main",
                                          ["a.md", "b.md"], stored_active)],
                "activeSessionId": "main"}
        self.seed(base, rev=1)
        # A client sends the other tab with the same name and list.
        peer = {"sessions": [self.session("main", "Main",
                                          ["a.md", "b.md"], "b.md")],
                "activeSessionId": "main"}
        r = self.post_state(peer, base)
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        sessions = r.get_json()["state"]["sessions"]
        self.assertEqual(sessions[0]["openFiles"], ["a.md", "b.md"])
        self.assertEqual(sessions[0]["activeFile"], stored_active)
        self.assertEqual(self.stored()["sessions"][0]["activeFile"],
                         stored_active)
        # A write from the older base leaves the stored tab where it was.
        r = self.post_state(base, base)
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        sessions = r.get_json()["state"]["sessions"]
        self.assertEqual(sessions[0]["openFiles"], ["a.md", "b.md"])
        self.assertEqual(sessions[0]["activeFile"], stored_active)
        self.assertEqual(self.stored(), r.get_json()["state"])

    def test_post_without_a_base_is_400_and_writes_nothing(self):
        self.seed({"lastFile": "a.md"}, rev=2)
        before = self.file_stamp(nb.STATE_FILE)
        for body in ({"id": self.wid, "state": {"lastFile": "b.md"}},
                     {"id": self.wid, "state": {"lastFile": "b.md"},
                      "base": None},
                     {"id": self.wid, "state": {"lastFile": "b.md"},
                      "base": []}):
            r = self.post("/api/workspace-state", body)
            self.assertEqual(r.status_code, 400, body)
            self.assertEqual(r.get_json()["code"], "bad_body")
        self.assertEqual(self.file_stamp(nb.STATE_FILE), before)
        self.assertEqual(self.stored(), {"lastFile": "a.md"})
        self.assertEqual(self.stored_rev(), 2)

    def test_a_replay_is_idempotent_on_the_state_but_bumps_the_rev(self):
        # A real client snapshot carries every state key, so a replay of the
        # same base and state converges on the same entry.
        base = {"sessions": [self.session("main", "Main", ["a.md"])],
                "pinnedFiles": [], "bookmarks": [], "recentFiles": [],
                "pinnedFolders": []}
        self.seed(base, rev=1)
        state = dict(base, sessions=[
            self.session("main", "Main", ["a.md", "b.md"])])
        first = self.post_state(state, base)
        self.assertEqual(first.status_code, 200)
        self.assertEqual(first.get_json()["rev"], 2)
        replay = self.post_state(state, base)
        self.assertEqual(replay.status_code, 200, replay.get_data(as_text=True))
        self.assertEqual(replay.get_json()["rev"], 3)
        self.assertEqual(replay.get_json()["state"], first.get_json()["state"])
        self.assertEqual(self.stored(), first.get_json()["state"])

    def test_the_rev_never_regresses_across_a_config_post(self):
        self.post_state({"lastFile": "a.md"}, {})
        self.assertEqual(self.stored_rev(), 1)
        r = self.post("/api/config", {
            "theme": "dark",
            "workspaceStateRev": {self.wid: 99},
            "workspaceState": {self.wid: {"lastFile": "clobbered.md"}},
        })
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        self.assertEqual(self.stored_rev(), 1)
        self.assertEqual(self.stored(), {"lastFile": "a.md"})
        r = self.get_state(rev=1)
        self.assertEqual(r.status_code, 304)
        r = self.post_state({"lastFile": "b.md"}, {"lastFile": "a.md"})
        self.assertEqual(r.get_json()["rev"], 2)

    def test_deleting_a_workspace_drops_its_state_and_rev(self):
        self.post_state({"lastFile": "default.md"}, {})
        ws = self.register("B", self.make_root())
        r = self.post_state({"lastFile": "b.md"}, {}, wid=ws["id"])
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        self.assertEqual(self.stored(ws["id"]), {"lastFile": "b.md"})
        self.assertEqual(self.stored_rev(ws["id"]), 1)
        r = self.client.delete("/api/workspaces/" + ws["id"])
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        self.assertNotIn(ws["id"], self.stored_states())
        self.assertNotIn(ws["id"], self.stored_revs())
        # The other workspace is untouched.
        self.assertEqual(self.stored(), {"lastFile": "default.md"})
        self.assertEqual(self.stored_rev(), 1)

    def test_a_viewer_may_get_and_is_refused_the_post(self):
        import bcrypt as _bcrypt
        nb._login_failures.clear()
        with open(nb.AUTH_FILE, "w", encoding="utf-8") as f:
            json.dump({
                "secret": "workspace-test-secret-not-used-for-signing",
                "admin_password_hash": _bcrypt.hashpw(
                    b"sync-admin-pw", _bcrypt.gensalt(4)).decode(),
                "viewer_password_hash": _bcrypt.hashpw(
                    b"sync-viewer-pw", _bcrypt.gensalt(4)).decode(),
            }, f)
        admin = nb.app.test_client()
        self.assertEqual(admin.post("/api/login",
                                    json={"password": "sync-admin-pw"}
                                    ).status_code, 200)
        r = admin.post("/api/workspace-state",
                       json={"id": self.wid, "base": {},
                             "state": {"lastFile": "a.md"}})
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        viewer = nb.app.test_client()
        self.assertEqual(viewer.post("/api/login",
                                     json={"password": "sync-viewer-pw"}
                                     ).status_code, 200)
        r = viewer.get("/api/workspace-state?id=" + self.wid)
        self.assertEqual(r.status_code, 200, r.get_data(as_text=True))
        self.assertEqual(r.get_json()["state"], {"lastFile": "a.md"})
        before = self.file_stamp(nb.STATE_FILE)
        r = viewer.post("/api/workspace-state",
                        json={"id": self.wid, "base": {},
                              "state": {"lastFile": "b.md"}})
        self.assertEqual(r.status_code, 403)
        self.assertEqual(r.get_json()["code"], "not_admin")
        self.assertEqual(self.file_stamp(nb.STATE_FILE), before)

    def test_the_conditional_and_the_body_carry_no_store_and_vary(self):
        self.post_state({"lastFile": "a.md"}, {})
        for rev, status in ((1, 304), (0, 200)):
            r = self.get_state(rev=rev)
            self.assertEqual(r.status_code, status)
            self.assertIn(nb.WORKSPACE_HEADER, r.headers.get("Vary", ""))
            self.assertIn("no-store", r.headers.get("Cache-Control", ""))

    def test_a_base_over_the_cap_is_400_before_the_workspace_lookup(self):
        # A base larger than any stored entry can never match one, so the cap
        # is checked before the merge and before the id is resolved: an
        # unknown workspace earns 400/base_too_large, not the 404 its id
        # alone would earn.
        stored = {"lastFile": "stored.md"}
        self.seed(stored, rev=3)
        big = {"pad": "b" * (nb.WORKSPACE_STATE_MAX_BYTES + 1)}
        before = self.file_stamp(nb.STATE_FILE)
        for wid in (self.wid, "ghost"):
            r = self.post_state({"lastFile": "sent.md"}, big, wid=wid)
            self.assertEqual(r.status_code, 400, wid)
            self.assertEqual(r.get_json()["code"], "base_too_large", wid)
            self.assertIn(
                "base exceeds %d bytes" % nb.WORKSPACE_STATE_MAX_BYTES,
                r.get_json()["error"], wid)
        # The same unknown id with a usable base is still a 404, so the
        # assertion above is about the order of the two checks.
        r = self.post_state({"lastFile": "sent.md"}, {}, wid="ghost")
        self.assertEqual(r.status_code, 404)
        self.assertEqual(r.get_json()["code"], "unknown_workspace")
        # No refused body wrote anything.
        self.assertEqual(self.file_stamp(nb.STATE_FILE), before)
        self.assertEqual(self.stored(), stored)
        self.assertEqual(self.stored_rev(), 3)

    def test_a_merge_that_grows_past_the_cap_is_400(self):
        # Each half is under the cap on its own; the merge carries both keys,
        # so only the merged size can catch it.
        pad = nb.WORKSPACE_STATE_MAX_BYTES - 4096
        stored = {"sessions": [self.session("main", "Main", ["a.md"])],
                  "activeSessionId": "main",
                  "serverPad": "s" * pad}
        self.assertLessEqual(nb._json_size(stored),
                             nb.WORKSPACE_STATE_MAX_BYTES)
        state = {"sessions": [self.session("main", "Main", ["a.md"])],
                 "activeSessionId": "main",
                 "clientPad": "c" * pad}
        self.assertLessEqual(nb._json_size(state),
                             nb.WORKSPACE_STATE_MAX_BYTES)
        self.assertGreater(
            nb._json_size(nb._merge_workspace_state(stored, {}, state)),
            nb.WORKSPACE_STATE_MAX_BYTES)
        self.seed(stored, rev=7)
        before = self.file_stamp(nb.STATE_FILE)
        r = self.post_state(state, {})
        self.assertEqual(r.status_code, 400, r.get_data(as_text=True))
        self.assertEqual(r.get_json()["code"], "state_too_large")
        self.assertIn("exceeds %d bytes" % nb.WORKSPACE_STATE_MAX_BYTES,
                      r.get_json()["error"])
        self.assertEqual(self.file_stamp(nb.STATE_FILE), before)
        self.assertEqual(self.stored(), stored)
        self.assertEqual(self.stored_rev(), 7)


class TestWorkspaceCacheHeaders(WorkspaceTestBase):
    """Gated reads must vary on the workspace header."""

    GATED_URLS = (
        "/api/tree", "/api/ls", "/api/file?path=Welcome.md",
        "/api/search?q=Welcome", "/api/config", "/api/info",
        "/api/workspaces", "/api/graph", "/api/todos",
    )

    def test_gated_reads_carry_the_vary_and_no_store_headers(self):
        for url in self.GATED_URLS:
            r = self.client.get(url)
            self.assertEqual(r.status_code, 200, url)
            vary = r.headers.get("Vary", "")
            self.assertIn(nb.WORKSPACE_HEADER, vary, url)
            self.assertIn("no-store", r.headers.get("Cache-Control", ""), url)

    def test_vary_is_sent_even_on_a_data_route_workspace_404(self):
        # Only the data routes 404 an unknown id; those are the responses a
        # cache must never serve for a different workspace.
        for method, url, body in self.DATA_ROUTE_CALLS:
            r = self.call(self.client, method, url, body,
                          {nb.WORKSPACE_HEADER: "ghost"})
            self.assertEqual(r.status_code, 404, url)
            self.assertIn(nb.WORKSPACE_HEADER, r.headers.get("Vary", ""), url)

    def test_non_data_routes_answer_an_unknown_id_with_less_data(self):
        # The same URL answers with a different notebook per header, so even
        # the fallback response must vary.
        for method, url, body in self.NON_DATA_ROUTE_CALLS:
            r = self.call(self.client, method, url, body,
                          {nb.WORKSPACE_HEADER: "ghost"})
            self.assertNotEqual(r.status_code, 404, url)
            self.assertIn(nb.WORKSPACE_HEADER, r.headers.get("Vary", ""), url)

    def test_workspace_state_response_varies_too(self):
        r = self.post("/api/workspace-state",
                      {"id": "default", "state": {"a": 1}, "base": {}})
        self.assertEqual(r.status_code, 200)
        self.assertIn(nb.WORKSPACE_HEADER, r.headers.get("Vary", ""))
        # The new read is a gated read too: no-store plus the Vary.
        r = self.client.get("/api/workspace-state?id=default")
        self.assertEqual(r.status_code, 200)
        self.assertIn(nb.WORKSPACE_HEADER, r.headers.get("Vary", ""))
        self.assertIn("no-store", r.headers.get("Cache-Control", ""))


if __name__ == "__main__":
    unittest.main(verbosity=2)