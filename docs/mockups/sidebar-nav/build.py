"""サイドメニュー整理のモック (docs/sidebar-nav-design.md) を作る。

python3 docs/mockups/sidebar-nav/build.py で HTML を書き、Chrome のヘッドレスで PNG にする。
アイコンは lucide (CDN)。画面の中身は架空のもので、本番データは使っていない。
"""

import pathlib
import subprocess

OUT = pathlib.Path(__file__).parent
CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"

# 今のサイドバー (src/components/sidebar.tsx の navItems / adminItems の順)
CURRENT = [
    ("検索", "search"), ("作業台", "hammer"), ("ギャラリー", "image"), ("Assets", "archive"),
    ("Inbox", "inbox"), ("エンティティ", "tag"), ("顔の確認", "scan-face"), ("動画の場面", "clapperboard"),
    ("聖地マップ", "map-pin"), ("記念日", "calendar-heart"), ("お知らせ", "megaphone"), ("クリップ", "scissors"),
    ("記事", "file-text"), ("口コミ管理", "message-circle"), ("レポ収集", "twitter"), ("X 言及監視", "radar"),
    ("ミーグリ", "sparkles"), ("ライブ", "music"), ("記事化の進捗", "list-checks"), ("曲", "list-music"),
    ("今日の発見", "lightbulb"), ("収集状況", "grid-3x3"), ("案内AIへの質問", "message-circle-question"),
    ("グラフ", "network"), ("テキスト分析", "bar-chart-3"), ("ダッシュボード", "layout-dashboard"),
    ("ステータス", "activity"),
]
CURRENT_ADMIN = [
    ("案内AI の運転", "power"), ("スケッチ生成の設定", "sparkles"), ("記事 AI のプロンプト", "file-text"),
    ("Instagram の監視対象", "instagram"), ("TikTok の監視対象", "clapperboard"), ("コスト", "wallet"),
    ("ユーザー管理", "users"), ("招待管理", "user-plus"),
]

# 提案 (グループ名, [(項目, アイコン, 備考)], 既定で閉じるか)
PROPOSED = [
    ("", [("検索", "search", ""), ("作業台", "hammer", "")], False),
    ("記事をつくる", [
        ("記事化の進捗", "list-checks", ""), ("記事", "file-text", ""), ("クリップ", "scissors", "badge"),
        ("ミーグリ", "sparkles", ""), ("ライブ", "music", ""),
    ], False),
    ("サイトに出す", [
        ("今日の発見", "lightbulb", ""), ("お知らせ", "megaphone", ""), ("記念日", "calendar-heart", ""),
        ("聖地マップ", "map-pin", ""), ("案内AI", "message-circle-question", ""),
    ], False),
    ("見る", [
        ("ギャラリー", "image", ""), ("動画の場面", "clapperboard", ""), ("アセット", "archive", ""),
    ], False),
    ("整える", [
        ("顔の確認", "scan-face", ""), ("Inbox", "inbox", ""), ("エンティティ", "tag", ""),
        ("曲", "list-music", ""), ("口コミ", "message-circle", ""),
    ], False),
    ("集める", [
        ("レポ収集", "twitter", ""), ("X 言及監視", "radar", ""), ("収集状況", "grid-3x3", ""),
    ], True),
    ("分析・運用", [
        ("ダッシュボード", "layout-dashboard", ""), ("テキスト分析", "bar-chart-3", ""), ("グラフ", "network", ""),
        ("ステータス", "activity", ""),
    ], True),
]

CSS = """
*{box-sizing:border-box}body{margin:0;font:14px/1.5 -apple-system,BlinkMacSystemFont,"Hiragino Kaku Gothic ProN",sans-serif;color:#0f172a;background:#fff}
svg.lucide{width:16px;height:16px;stroke-width:2;flex:none}
.app{display:flex;height:100vh}
.side{width:224px;flex:none;border-right:1px solid #e2e8f0;display:flex;flex-direction:column;background:#fff}
.brand{display:flex;gap:10px;align-items:center;padding:12px 16px;border-bottom:1px solid #e2e8f0}
.logo{width:32px;height:32px;border-radius:6px;background:linear-gradient(135deg,#818cf8,#f472b6)}
.brand b{display:block;font-size:14px}.brand small{font-size:12px;color:#64748b}
.new{margin:8px 12px;padding:7px;border-radius:6px;background:#2563eb;color:#fff;font-size:13px;display:flex;gap:6px;justify-content:center;align-items:center}
.nav{flex:1;overflow:hidden;padding:8px}
.item{display:flex;align-items:center;gap:8px;padding:7px 12px;border-radius:6px;font-size:14px;color:#475569}
.item.on{background:#f1f5f9;color:#0f172a;font-weight:600}
.badge{margin-left:auto;font-size:10px;padding:1px 6px;border-radius:9px;background:#e0f2fe;color:#0369a1}
.sep{border-top:1px solid #f1f5f9;margin:8px 12px}
.gh{display:flex;align-items:center;justify-content:space-between;padding:10px 12px 3px;font-size:11px;font-weight:600;color:#94a3b8;letter-spacing:.04em}
.gh svg.lucide{width:12px;height:12px}
.foot{border-top:1px solid #e2e8f0;padding:10px 16px;font-size:12px;display:flex;align-items:center;gap:8px}
.foot .grow{flex:1}.foot .ic{color:#64748b;display:flex;gap:12px}
.main{flex:1;padding:24px;background:#fff;overflow:hidden}
.h1{font-size:20px;font-weight:700;margin-bottom:12px}
.box{height:38px;border:1px solid #e2e8f0;border-radius:8px;margin-bottom:14px}
.grid{display:grid;grid-template-columns:repeat(4,1fr);gap:10px}.grid div{aspect-ratio:4/3;background:#f1f5f9;border-radius:8px}
.cap{position:fixed;right:10px;top:10px;font-size:11px;background:#0f172acc;color:#fff;padding:3px 8px;border-radius:5px}
/* スマホ */
.phone{width:390px;height:844px;position:relative;overflow:hidden;background:#fff}
.top{height:48px;margin-top:47px;border-bottom:1px solid #e2e8f0;display:flex;align-items:center;gap:8px;padding:0 12px}
.status{position:absolute;top:0;left:0;right:0;height:47px;display:flex;justify-content:space-between;align-items:center;padding:0 28px;font-size:15px;font-weight:600}
.pill{margin-left:auto;display:flex;gap:4px;align-items:center;border:1px solid #c7d2fe;background:#eef2ff;color:#4338ca;border-radius:999px;padding:5px 12px;font-size:12px}
.pbody{padding:12px 16px}
.pgrid{display:grid;grid-template-columns:repeat(3,1fr);gap:6px}.pgrid div{aspect-ratio:1;background:#f1f5f9;border-radius:6px}
.fab{position:absolute;right:16px;bottom:34px;width:56px;height:56px;border-radius:50%;background:#2563eb;color:#fff;display:flex;align-items:center;justify-content:center;box-shadow:0 6px 16px #2563eb55}
.fab svg.lucide{width:24px;height:24px}
.scrim{position:absolute;inset:0;background:#0000004d}
.drawer{position:absolute;top:0;left:0;bottom:0;width:256px;background:#fff;padding-top:47px;border-right:1px solid #e2e8f0;display:flex;flex-direction:column}
.drawer .nav{padding:8px}
.tabs{position:absolute;left:0;right:0;bottom:0;height:83px;border-top:1px solid #e2e8f0;background:#fffffff2;display:flex;padding-bottom:30px}
.tab{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;font-size:10px;color:#64748b}
.tab svg.lucide{width:22px;height:22px}
.tab.on{color:#4338ca}
.tab .plus{width:44px;height:32px;border-radius:10px;background:#2563eb;color:#fff;display:flex;align-items:center;justify-content:center}
.sheet{position:absolute;left:0;right:0;bottom:0;top:95px;background:#f8fafc;border-radius:14px 14px 0 0;overflow:hidden;padding:8px 14px 100px}
.grab{width:36px;height:5px;border-radius:3px;background:#cbd5e1;margin:2px auto 8px}
.sec{font-size:12px;font-weight:600;color:#64748b;margin:10px 4px 6px}
.tiles{display:grid;grid-template-columns:repeat(5,1fr);gap:5px}
.tile{background:#fff;border:1px solid #e2e8f0;border-radius:12px;height:62px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:5px;font-size:10px;color:#334155;text-align:center;line-height:1.2}
.tile svg.lucide{width:20px;height:20px;color:#4338ca}
.more{font-size:12px;color:#4338ca;margin:8px 4px}
"""

HEAD = f"""<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>サイドメニュー モック</title>
<style>{CSS}</style><script src="https://unpkg.com/lucide@0.469.0/dist/umd/lucide.min.js"></script></head><body>"""
TAIL = "<script>lucide.createIcons()</script></body></html>"


def item(label, icon, on=False, badge=""):
    b = f'<span class="badge">{badge}</span>' if badge else ""
    return f'<div class="item{" on" if on else ""}"><i data-lucide="{icon}"></i>{label}{b}</div>'


def main_area():
    return ('<div class="main"><div class="h1">検索</div><div class="box"></div>'
            + '<div class="grid">' + "<div></div>" * 12 + "</div></div>")


def current_pc():
    nav = "".join(item(l, i, l == "検索", "12" if l == "クリップ" else "") for l, i in CURRENT)
    nav += '<div class="sep"></div>' + "".join(item(l, i) for l, i in CURRENT_ADMIN)
    return (HEAD + '<div class="app"><div class="side"><div class="brand"><div class="logo"></div><div><b>Akashic</b><small>Sekai Nina</small></div></div>'
            + '<div class="new"><i data-lucide="plus"></i>新規</div>'
            + f'<div class="nav">{nav}</div><div class="foot"><span class="grow">オーナー<br>ログアウト</span></div></div>'
            + main_area() + '</div><div class="cap">今: 35 項目 (admin)。20 項目目より下 (15 項目) は画面外</div>' + TAIL)


def proposed_pc():
    nav = ""
    for g, items, closed in PROPOSED:
        if g:
            chev = "chevron-right" if closed else "chevron-down"
            nav += f'<div class="gh">{g}<i data-lucide="{chev}"></i></div>'
        if closed:
            continue
        for l, i, note in items:
            nav += item(l, i, l == "検索", "12" if note == "badge" else "")
    foot = ('<div class="foot"><span class="grow">オーナー</span><span class="ic"><i data-lucide="settings"></i>'
            '<i data-lucide="log-out"></i></span></div>')
    return (HEAD + '<div class="app"><div class="side"><div class="brand"><div class="logo"></div><div><b>Akashic</b><small>Sekai Nina</small></div></div>'
            + '<div class="new"><i data-lucide="plus"></i>新規</div>'
            + f'<div class="nav">{nav}</div>{foot}</div>'
            + main_area() + '</div><div class="cap">提案: 7 グループ・見える項目 22。管理 8 項目は ⚙ 設定へ</div>' + TAIL)


def phone_frame(inner):
    return (HEAD.replace("<body>", '<body style="background:#e2e8f0">')
            + '<div class="phone"><div class="status"><span>9:41</span><span>●●●</span></div>' + inner + "</div>" + TAIL)


def phone_page(title="検索", pill=True):
    p = '<div class="pill"><i data-lucide="hammer"></i>作業台</div>' if pill else ""
    return (f'<div class="top"><i data-lucide="menu"></i><div class="logo" style="width:24px;height:24px"></div><b>Akashic</b>{p}</div>'
            f'<div class="pbody"><div class="h1">{title}</div><div class="box"></div><div class="pgrid">' + "<div></div>" * 15 + "</div></div>")


def current_phone_menu():
    nav = "".join(item(l, i, l == "検索") for l, i in CURRENT)
    return phone_frame(phone_page() + '<div class="fab"><i data-lucide="plus"></i></div><div class="scrim"></div>'
                       + f'<div class="drawer"><div class="brand"><div class="logo"></div><div><b>Akashic</b><small>Sekai Nina</small></div></div><div class="nav">{nav}</div></div>'
                       + '<div class="cap">今: 左から出る一覧。27 項目のうち見えるのは約 20</div>')


def tabbar(on):
    tabs = [("検索", "search"), ("ギャラリー", "image"), ("+", "plus"), ("作業台", "hammer"), ("メニュー", "layout-grid")]
    h = '<div class="tabs">'
    for l, i in tabs:
        if l == "+":
            h += f'<div class="tab"><span class="plus"><i data-lucide="{i}"></i></span>新規</div>'
        else:
            h += f'<div class="tab{" on" if l == on else ""}"><i data-lucide="{i}"></i>{l}</div>'
    return h + "</div>"


def proposed_phone_home():
    top = '<div class="top"><b style="font-size:17px">検索</b><span style="margin-left:auto;color:#64748b"><i data-lucide="sliders-horizontal"></i></span></div>'
    body = '<div class="pbody"><div class="box"></div><div class="pgrid">' + "<div></div>" * 15 + "</div></div>"
    return phone_frame(top + body + tabbar("検索") + '<div class="cap">提案: 下のタブ 5 つ。ページ名が上に出る</div>')


def proposed_phone_menu():
    h = '<div class="top"><b style="font-size:17px">検索</b></div><div class="scrim"></div><div class="sheet"><div class="grab"></div>'
    for g, items, closed in PROPOSED[1:]:
        h += f'<div class="sec">{g}</div><div class="tiles">'
        for l, i, _ in items:
            h += f'<div class="tile"><i data-lucide="{i}"></i>{l}</div>'
        h += "</div>"
    h += '<div class="more"><i data-lucide="settings" style="width:12px;height:12px"></i> 設定・ログアウト</div></div>'
    return phone_frame(h + tabbar("メニュー") + '<div class="cap">提案: 「メニュー」はグループごとのタイル</div>')


def proposed_phone_studio():
    top = '<div class="top"><i data-lucide="chevron-left"></i><b>秋のおでかけ</b><span style="margin-left:auto;font-size:12px;color:#4338ca">保存</span></div>'
    body = '<div class="pbody"><div class="box" style="height:520px"></div></div>'
    tabs = ('<div class="tabs"><div class="tab"><i data-lucide="package"></i>素材</div><div class="tab on"><i data-lucide="pen-line"></i>本文</div>'
            '<div class="tab"><i data-lucide="bot"></i>出典・AI</div></div>')
    return phone_frame(top + body + tabs + '<div class="cap">作業台の中: 全体のタブを隠し、作業台のタブだけ</div>')


PAGES = {
    "current-pc": (current_pc, "1280,900"),
    "proposed-pc": (proposed_pc, "1280,900"),
    "current-phone": (current_phone_menu, "390,844"),
    "proposed-phone": (proposed_phone_home, "390,844"),
    "proposed-phone-menu": (proposed_phone_menu, "390,844"),
    "proposed-phone-studio": (proposed_phone_studio, "390,844"),
}

for name, (fn, size) in PAGES.items():
    html = OUT / f"{name}.html"
    html.write_text(fn(), encoding="utf-8")
    subprocess.run([CHROME, "--headless=new", "--hide-scrollbars", f"--window-size={size}",
                    "--virtual-time-budget=4000", f"--screenshot={OUT / (name + '.png')}", html.as_uri()],
                   check=True, capture_output=True)
    print(name)
