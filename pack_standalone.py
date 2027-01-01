"""Pack modular wows_curve_lab files into a single offline standalone HTML."""
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parent
OUT_HTML = ROOT / "wows_curve_lab_standalone.html"


def escape_inline_script(js: str) -> str:
    # Prevent premature </script> closing inside HTML script tags.
    return js.replace("</script", r"<\/script").replace("</SCRIPT", r"<\/SCRIPT")


def escape_inline_style(css: str) -> str:
    return css.replace("</style", r"<\/style").replace("</STYLE", r"<\/STYLE")


def build_standalone() -> Path:
    html = (ROOT / "index.html").read_text(encoding="utf-8")
    css = (ROOT / "styles.css").read_text(encoding="utf-8")
    guard_js = (ROOT / "boot-guard.js").read_text(encoding="utf-8")
    data_js = (ROOT / "data.js").read_text(encoding="utf-8")
    app_js = (ROOT / "app.js").read_text(encoding="utf-8")

    # 1. Relax CSP script-src to allow inline scripts while preserving zero-network isolation.
    csp_re = re.compile(r'script-src\s+[^;"]+')
    assert csp_re.search(html), "Expected CSP script-src directive in index.html"
    html = csp_re.sub("script-src 'unsafe-inline'", html, count=1)
    assert "connect-src 'self'" in html, "Expected connect-src 'self' in index.html"
    html = html.replace("connect-src 'self'", "connect-src 'none'", 1)
    for directive in ("manifest-src 'self'; ", "worker-src 'self'; "):
        assert directive in html, f"Expected {directive!r} in index.html"
        html = html.replace(directive, "", 1)

    for link_re in (
        re.compile(r'^\s*<link rel="icon" href="icon\.svg"[^>]*>\r?\n', re.M),
        re.compile(r'^\s*<link rel="manifest" href="manifest\.webmanifest"[^>]*>\r?\n', re.M),
    ):
        html, n = link_re.subn("", html, count=1)
        assert n == 1, f"Expected matching link tag for {link_re.pattern}"

    # 2. Inline styles.css in <head>.
    css_re = re.compile(r'<link rel="stylesheet" href="styles\.css(?:\?v=[^"]+)?">')
    html, n = css_re.subn(lambda _: f"<style>\n{escape_inline_style(css)}\n</style>", html, count=1)
    assert n == 1, "Expected styles.css link tag in index.html"

    # 3. Remove external deferred script tags from <head> and inject inline scripts before </body>.
    for name in ("boot-guard.js", "data.js", "app.js"):
        tag_re = re.compile(rf'^\s*<script defer src="{re.escape(name)}(?:\?v=[^"]+)?"></script>\r?\n', re.M)
        html, n = tag_re.subn("", html, count=1)
        assert n == 1, f"Expected script tag for {name} in index.html"

    body_close = "</body>"
    assert body_close in html, "Expected </body> in index.html"
    scripts = (
        "<script>window.__WOWS_STANDALONE__ = true;</script>\n"
        "<script>\n"
        + escape_inline_script(guard_js).rstrip()
        + "\n</script>\n<script>\n"
        + escape_inline_script(data_js).rstrip()
        + "\n</script>\n<script>\n"
        + escape_inline_script(app_js).rstrip()
        + "\n</script>\n</body>"
    )
    html = html.replace(body_close, scripts, 1)

    OUT_HTML.write_text(html, encoding="utf-8")
    return OUT_HTML


if __name__ == "__main__":
    out = build_standalone()
    print(f"Packed {out.name}: {out.stat().st_size:,} bytes ({out.stat().st_size / 1024 / 1024:.2f} MB)")
