"""Render the maintained beginner manual as a self-contained offline HTML file."""
import base64
import html
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def inline(text):
    return re.sub(r'https?://[^\s，。；）]+', lambda m: f'<a href="{m[0]}">{m[0]}</a>', html.escape(text))


def render():
    lines = (ROOT / 'docs/本地工具使用说明.md').read_text(encoding='utf-8').splitlines()
    blocks = []
    i = 0
    while i < len(lines):
        s = lines[i].strip()
        if not s:
            i += 1
            continue
        if s.startswith('#'):
            m = re.match(r'^(#{1,6}) (.*)', s)
            level = len(m[1])
            blocks.append(f'<h{level}>{inline(m[2])}</h{level}>')
        elif s.startswith('!['):
            m = re.fullmatch(r'!\[(.*?)\]\((.*?)\)', s)
            data = base64.b64encode((ROOT / 'docs' / m[2]).read_bytes()).decode()
            caption = html.escape(m[1], quote=True)
            blocks.append(f'<figure><img src="data:image/png;base64,{data}" alt="{caption}"><figcaption>{caption}</figcaption></figure>')
        elif s.startswith('|'):
            rows = []
            while i < len(lines) and lines[i].strip().startswith('|'):
                row = [x.strip() for x in lines[i].strip().strip('|').split('|')]
                if not all(re.fullmatch(r':?-+:?', x) for x in row):
                    rows.append(row)
                i += 1
            blocks.append('<div class="table-wrap"><table><thead><tr>' + ''.join('<th>'+inline(x)+'</th>' for x in rows[0]) + '</tr></thead><tbody>' + ''.join('<tr>'+''.join('<td>'+inline(x)+'</td>' for x in row)+'</tr>' for row in rows[1:]) + '</tbody></table></div>')
            continue
        elif s.startswith('- ') or re.match(r'^\d+\. ', s):
            ordered = bool(re.match(r'^\d+\. ', s))
            tag = 'ol' if ordered else 'ul'
            items = []
            while i < len(lines):
                match = re.match(r'^\d+\. (.*)', lines[i].strip()) if ordered else re.match(r'^- (.*)', lines[i].strip())
                if not match:
                    break
                items.append('<li>'+inline(match[1])+'</li>')
                i += 1
            blocks.append('<'+tag+'>'+''.join(items)+'</'+tag+'>')
            continue
        else:
            blocks.append('<p>'+inline(s)+'</p>')
        i += 1
    style = 'body{max-width:1000px;margin:40px auto;padding:0 24px;font:17px/1.85 "Microsoft YaHei",sans-serif;color:#182235;background:white}h1{font-size:30px;color:#153d92}h2{margin-top:2em;font-size:25px;color:#153d92}h3{margin-top:1.7em;font-size:21px}a{color:#2257d6;overflow-wrap:anywhere}table{border-collapse:collapse;width:100%;font-size:15px}td,th{border:1px solid #ccd3de;padding:10px;text-align:left;vertical-align:top}th{background:#f2f5fa}img{max-width:100%;height:auto;border:1px solid #ddd;border-radius:12px}figure{margin:28px 0}figcaption{color:#526078;font-size:14px}li{margin:8px 0}.table-wrap{overflow-x:auto}@media(max-width:600px){body{font-size:16px;margin:20px auto;padding:0 14px}table{font-size:13px}td,th{padding:6px}}@media print{body{max-width:none;margin:0}table,figure{break-inside:avoid}}'
    out = '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>市场观察 安装与使用手册</title><style>'+style+'</style><body>'+'\n'.join(blocks)+'</body></html>'
    (ROOT / 'docs/使用说明.html').write_text(out, encoding='utf-8')


if __name__ == '__main__':
    render()
