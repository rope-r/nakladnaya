import json
import math
import re
import os
import socket
import ipaddress
import sys
import threading
import traceback
import zipfile
import time
from datetime import datetime
from functools import lru_cache
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from xml.sax.saxutils import escape
from urllib.parse import urlparse

from jaan_secure_print import load_printer, bridge_page

SECURE_PRINTER = None

def secure_printer():
    global SECURE_PRINTER
    if SECURE_PRINTER is None:
        SECURE_PRINTER = load_printer()
    return SECURE_PRINTER

APP_VERSION = '13.1.0'
HOST = '0.0.0.0'
PORT = 8765
MAX_BODY_BYTES = 3500000
REQUEST_TIMEOUT_SECONDS = 8
FIRST_BYTE_TIMEOUT_SECONDS = 2.5
LOG_MAX_BYTES = 2 * 1024 * 1024
LOG_BACKUPS = 3
APP_DIR = Path(os.environ.get('JAAN_HOME', Path(__file__).resolve().parent))
PRINTER_HINT_FILE = APP_DIR / 'printer_name.txt'
LOG_DIR = Path.home() / 'Documents' / 'Jaan Print' / 'logs'
RECEIVED_DIR = Path.home() / 'Documents' / 'Jaan Print' / 'received'
RECEIVED_DIR.mkdir(parents=True, exist_ok=True)
LOG_FILE = LOG_DIR / 'server.log'
LOG_LOCK = threading.Lock()
PRINT_LOCK = threading.Lock()
SAVE_LOCK = threading.Lock()


try:
    import win32con
    import win32print
    import win32ui
    from PIL import Image, ImageDraw, ImageFont, ImageWin
    from zeroconf import IPVersion, ServiceInfo, Zeroconf
except Exception as exc:
    print('ОШИБКА: не установлены необходимые модули Python (pywin32 / Pillow / zeroconf).')
    print('Запустите «JAAN Print Server.bat» — он установит всё автоматически.')
    print(exc)
    raise



def _paper_mode(payload):
    p = str((payload or {}).get("paper_size", "A5")).upper().strip()
    return "A4" if p == "A4" else "A5"

def _rotate_log_if_needed():
    """Keep server.log bounded during long unattended operation."""
    try:
        if not LOG_FILE.exists() or LOG_FILE.stat().st_size < LOG_MAX_BYTES:
            return
        oldest = LOG_FILE.with_name(f'{LOG_FILE.name}.{LOG_BACKUPS}')
        if oldest.exists():
            oldest.unlink()
        for idx in range(LOG_BACKUPS - 1, 0, -1):
            src = LOG_FILE.with_name(f'{LOG_FILE.name}.{idx}')
            if src.exists():
                src.replace(LOG_FILE.with_name(f'{LOG_FILE.name}.{idx + 1}'))
        LOG_FILE.replace(LOG_FILE.with_name(f'{LOG_FILE.name}.1'))
    except Exception:
        pass


def write_log(message):
    try:
        LOG_DIR.mkdir(parents=True, exist_ok=True)
        line = f"[{datetime.now().strftime('%Y-%m-%d %H:%M:%S')}] {message}"
        with LOG_LOCK:
            _rotate_log_if_needed()
            with LOG_FILE.open('a', encoding='utf-8') as f:
                f.write(line + "\n")
    except Exception:
        pass


def log_exception(prefix, exc):
    text = f"{prefix}: {exc}\n{traceback.format_exc()}"
    print(text, flush=True)
    write_log(text)


def safe_num(v):
    try:
        n = float(str(v).replace(' ', '').replace(',', '.'))
        return n if math.isfinite(n) else 0.0
    except Exception:
        return 0.0


def money(v):
    return f'{safe_num(v):,.2f}'.replace(',', ' ').replace('.', ',')


def list_printers():
    # This server is built for the local USB Pantum. Avoid enumerating stale Windows
    # network-printer connections, which can block for seconds when a share is offline.
    flags = win32print.PRINTER_ENUM_LOCAL
    names = []
    for p in win32print.EnumPrinters(flags):
        # pywin32 commonly returns (flags, description, name, comment)
        if len(p) >= 3 and p[2]:
            names.append(str(p[2]))
    return sorted(set(names), key=str.lower)



def safe_list_printers():
    try:
        return list_printers()
    except Exception as e:
        write_log(f'Printer enumeration warning: {e}')
        return []


def configured_hint():
    try:
        text = PRINTER_HINT_FILE.read_text(encoding='utf-8-sig').strip()
        return text or None
    except (FileNotFoundError, OSError, UnicodeDecodeError):
        return None


def choose_printer():
    printers = list_printers()
    if not printers:
        raise RuntimeError('Windows не видит ни одного установленного принтера.')

    hint = configured_hint()
    if hint:
        exact = next((p for p in printers if p.casefold() == hint.casefold()), None)
        if exact:
            return exact
        partial = next((p for p in printers if hint.casefold() in p.casefold()), None)
        if partial:
            return partial
        raise RuntimeError(
            f'В printer_name.txt указан «{hint}», но такого принтера Windows не видит. '
            f'Доступно: {", ".join(printers)}'
        )

    scored = []
    for p in printers:
        low = p.casefold()
        score = 0
        if 'bp2300' in low:
            score += 100
        if 'pantum' in low:
            score += 50
        if 'series' in low:
            score += 5
        scored.append((score, p))
    scored.sort(reverse=True)
    if scored and scored[0][0] > 0:
        return scored[0][1]

    default = win32print.GetDefaultPrinter()
    if default in printers:
        return default
    raise RuntimeError('Pantum BP2300 не найден. Запустите tools\\diagnose_printer.bat и проверьте список принтеров.')



@lru_cache(maxsize=4)
def _font_path(bold=False):
    fonts = Path(os.environ.get('WINDIR', r'C:\\Windows')) / 'Fonts'
    candidates = ['arialbd.ttf', 'segoeuib.ttf'] if bold else ['arial.ttf', 'segoeui.ttf']
    for name in candidates:
        path = fonts / name
        if path.exists():
            return str(path)
    raise RuntimeError('Не найден системный шрифт Arial/Segoe UI.')


@lru_cache(maxsize=32)
def _pil_font(px, bold=False):
    return ImageFont.truetype(_font_path(bool(bold)), max(10, int(px)))


def _wrap_text(draw, text, font, max_width):
    text = str(text or '').strip()
    if not text:
        return ['']
    lines = []
    for paragraph in text.splitlines() or ['']:
        words = paragraph.split()
        if not words:
            lines.append('')
            continue
        line = ''
        for word in words:
            # Split a single very long token so it cannot run outside the page.
            if draw.textbbox((0, 0), word, font=font)[2] > max_width:
                if line:
                    lines.append(line)
                    line = ''
                part = ''
                for ch in word:
                    test = part + ch
                    if part and draw.textbbox((0, 0), test, font=font)[2] > max_width:
                        lines.append(part)
                        part = ch
                    else:
                        part = test
                line = part
                continue
            test = f'{line} {word}'.strip()
            if line and draw.textbbox((0, 0), test, font=font)[2] > max_width:
                lines.append(line)
                line = word
            else:
                line = test
        if line:
            lines.append(line)
    return lines or ['']


def _text_right(draw, x_right, y, text, font, fill='black'):
    box = draw.textbbox((0, 0), str(text), font=font)
    draw.text((x_right - (box[2] - box[0]), y), str(text), font=font, fill=fill)


def _render_invoice_pages(inv, page_w, page_h, dpi_x, dpi_y, paper_mode='A5', count_only=False):
    """Render invoice on A5 (upper half of A4) or full A4.

    Intermediate pages use all available table space. Total/comment are placed
    after all items. Long comments continue on extra pages instead of truncating.
    """
    mmx=lambda mm:int(mm*dpi_x/25.4)
    mmy=lambda mm:int(mm*dpi_y/25.4)
    paper_mode='A4' if str(paper_mode).upper()=='A4' else 'A5'
    cut_y=page_h if paper_mode=='A4' else page_h//2
    left,right=mmx(10),page_w-mmx(10)
    top=mmy(7)
    slip_bottom=cut_y-mmy(7)
    content_bottom=slip_bottom-mmy(7)
    content_w=right-left

    title_font=_pil_font(15.5*dpi_y/72,True)
    normal_font=_pil_font(8.8*dpi_y/72,False)
    bold_font=_pil_font(8.8*dpi_y/72,True)
    total_font=_pil_font(13.5*dpi_y/72,True)
    small_font=_pil_font(7.2*dpi_y/72,False)

    x0=left;x1=left+int(content_w*.53);x2=left+int(content_w*.66);x3=left+int(content_w*.82);x4=right
    thin=max(1,int(dpi_x/400));pages=[]

    def crop_marks(d):
        if paper_mode=='A5':
            mark=mmx(5)
            d.line((0,cut_y,mark,cut_y),fill=(150,150,150),width=thin)
            d.line((page_w-mark,cut_y,page_w,cut_y),fill=(150,150,150),width=thin)

    def footer(d):
        text='Jaan · пав.609, 12 ряд'
        box=d.textbbox((0,0),text,font=small_font)
        d.text(((page_w-(box[2]-box[0]))//2,slip_bottom-mmy(4)),text,font=small_font,fill='black')

    def fresh(kind='items',first=False):
        img=Image.new('RGB',(1,1) if count_only else (page_w,page_h),'white');d=ImageDraw.Draw(img);crop_marks(d);y=top
        if kind=='comment':
            d.text((left,y),'Накладная — комментарий',font=title_font,fill='black')
            return img,d,y+mmy(10)
        d.text((left,y),'Накладная' if first else 'Накладная — продолжение',font=title_font,fill='black');y+=mmy(8)
        if first:
            d.text((left,y),f'Дата: {inv.get("date") or datetime.now().strftime("%d.%m.%Y")}',font=normal_font,fill='black');y+=mmy(5)
            recipient = f'Получатель: {inv.get("customer") or "—"}'
            recipient_lines = _wrap_text(d, recipient, normal_font, right-left)
            recipient_step = max(mmy(4.5), d.textbbox((0,0),'Ag',font=normal_font)[3] + mmy(.6))
            for recipient_line in recipient_lines:
                if y+recipient_step>content_bottom:
                    finish(img,d)
                    img=Image.new('RGB',(1,1) if count_only else (page_w,page_h),'white');d=ImageDraw.Draw(img);crop_marks(d);y=top
                    d.text((left,y),'Накладная — продолжение',font=title_font,fill='black');y+=mmy(10)
                d.text((left,y),recipient_line,font=normal_font,fill='black');y+=recipient_step
            y+=mmy(2)
        else:y+=mmy(2)
        if y+mmy(7)>content_bottom:
            finish(img,d)
            return fresh('items',False)
        d.text((x0,y),'Товар',font=bold_font,fill='black')
        _text_right(d,x2-mmx(1),y,'Кол-во',bold_font);_text_right(d,x3-mmx(1),y,'Цена',bold_font);_text_right(d,x4,y,'Сумма',bold_font)
        y+=mmy(5);d.line((left,y,right,y),fill='black',width=thin)
        return img,d,y

    def finish(img,d):
        footer(d);pages.append(None if count_only else img)

    img,draw,y=fresh('items',True)
    items=inv.get('items') if isinstance(inv.get('items'),list) else []

    for raw in items:
        item=raw if isinstance(raw,dict) else {}
        name=str(item.get('name') or 'Товар');qty=str(item.get('qty') or '');price=safe_num(item.get('price'))
        lines=_wrap_text(draw,name,normal_font,x1-x0-mmx(2))
        line_h=max(mmy(4),draw.textbbox((0,0),'Ag',font=normal_font)[3]+mmy(.6))
        row_h=max(mmy(6.5),len(lines)*line_h+mmy(1.5))
        if y+row_h>content_bottom and row_h<=content_bottom-(top+mmy(15)):
            finish(img,draw);img,draw,y=fresh('items',False)
        pos=0
        while pos<len(lines):
            capacity=int((content_bottom-y-mmy(1.5))//line_h)
            if capacity<1:
                finish(img,draw);img,draw,y=fresh('items',False)
                capacity=int((content_bottom-y-mmy(1.5))//line_h)
                if capacity<1:
                    raise ValueError('Недостаточно места на странице для строки накладной')
            chunk=lines[pos:pos+capacity]
            ty=y+mmy(.7)
            for line in chunk:
                draw.text((x0,ty),line,font=normal_font,fill='black');ty+=line_h
            if pos==0:
                _text_right(draw,x2-mmx(1),y+mmy(.7),qty,normal_font)
                _text_right(draw,x3-mmx(1),y+mmy(.7),money(price),normal_font)
                _text_right(draw,x4,y+mmy(.7),money(safe_num(item.get('qty'))*price),normal_font)
            pos+=len(chunk)
            y+=max(mmy(6.5),len(chunk)*line_h+mmy(1.5))
            draw.line((left,y,right,y),fill=(120,120,120),width=thin)
            if pos<len(lines):
                finish(img,draw);img,draw,y=fresh('items',False)

    total=inv.get('total')
    if total is None:
        total=sum(safe_num(i.get('qty'))*safe_num(i.get('price')) for i in items if isinstance(i,dict))
    if y+mmy(14)>content_bottom:
        finish(img,draw);img,draw,y=fresh('items',False)
    y+=mmy(3)
    discount=safe_num(inv.get('discount'))
    if discount>0:
        subtotal=sum(safe_num(i.get('qty'))*safe_num(i.get('price')) for i in items if isinstance(i,dict))
        total=max(0,round(subtotal-discount,2))
        new_text=money(total)
        old_text=money(subtotal)
        new_w=draw.textlength(new_text,font=total_font)
        old_w=draw.textlength(old_text,font=normal_font)
        old_right=right-new_w-mmx(4)
        _text_right(draw,old_right-old_w-mmx(3),y,'Итого:',total_font)
        old_x=old_right-old_w
        draw.text((old_x,y),old_text,font=normal_font,fill=(90,90,90))
        bounds=draw.textbbox((old_x,y),old_text,font=normal_font)
        mid=(bounds[1]+bounds[3])/2
        draw.line((old_x,mid,old_right,mid),fill=(90,90,90),width=thin)
        _text_right(draw,right,y,new_text,total_font)
    else:
        _text_right(draw,right,y,f'Итого: {money(total)}',total_font)
    y+=mmy(10)

    comment='\n'.join(x for x in [str(inv.get('comment') or '').strip(),str(inv.get('debtSummary') or '').strip()] if x)
    if not comment:
        finish(img,draw);return pages

    lines=_wrap_text(draw,comment,normal_font,right-left)
    step=max(mmy(4.5),draw.textbbox((0,0),'Ag',font=normal_font)[3]+mmy(.8))
    pos=0;first=True
    while pos<len(lines):
        if y+mmy(6)+step>content_bottom:
            finish(img,draw);img,draw,y=fresh('comment',False);first=False
        draw.text((left,y),'Комментарий:' if first else 'Комментарий — продолжение:',font=bold_font,fill='black');y+=mmy(5)
        while pos<len(lines) and y+step<=content_bottom:
            draw.text((left,y),lines[pos],font=normal_font,fill='black');y+=step;pos+=1
        if pos<len(lines):
            finish(img,draw);img,draw,y=fresh('comment',False);first=False
    finish(img,draw)
    return pages


def estimate_invoice(inv, printer_name):
    dc = win32ui.CreateDC()
    try:
        dc.CreatePrinterDC(printer_name)
        dimensions = [dc.GetDeviceCaps(c) for c in (win32con.HORZRES, win32con.VERTRES, win32con.LOGPIXELSX, win32con.LOGPIXELSY)]
        return {paper: len(_render_invoice_pages(inv, *dimensions, paper, count_only=True)) for paper in ('A5', 'A4')}
    finally:
        dc.DeleteDC()

def print_invoice(inv, printer_name):
    paper_mode = _paper_mode(inv)
    dc = win32ui.CreateDC()
    doc_started = False
    try:
        dc.CreatePrinterDC(printer_name)
        page_w = dc.GetDeviceCaps(win32con.HORZRES)
        page_h = dc.GetDeviceCaps(win32con.VERTRES)
        dpi_x = dc.GetDeviceCaps(win32con.LOGPIXELSX)
        dpi_y = dc.GetDeviceCaps(win32con.LOGPIXELSY)
        pages = _render_invoice_pages(inv, page_w, page_h, dpi_x, dpi_y, paper_mode)

        dc.StartDoc('Jaan - Invoice')
        doc_started = True
        for img in pages:
            dc.StartPage()
            dib = ImageWin.Dib(img)
            dib.draw(dc.GetHandleOutput(), (0, 0, page_w, page_h))
            dc.EndPage()
        dc.EndDoc()
        doc_started = False
    except Exception:
        if doc_started:
            try:
                dc.AbortDoc()
            except Exception:
                pass
        raise
    finally:
        try:
            dc.DeleteDC()
        except Exception:
            pass



def print_catalogue(inv, printer_name):
    try:
        from jaan_catalog_pdf import print_catalogue_pdf
    except ImportError:
        raise RuntimeError('Обновите папку Windows: рядом с сервером нужен файл jaan_catalog_pdf.py.') from None
    return print_catalogue_pdf(inv, printer_name, win32ui.CreateDC,
                              lambda image, dc, box: ImageWin.Dib(image).draw(dc.GetHandleOutput(), box),
                              win32con.HORZRES, win32con.VERTRES)


def _clean_xml_text(value, max_chars=32767):
    """Return text valid for XML 1.0 and Excel inline strings.

    Imported/customer-entered text may contain C0 control characters (for
    example from copied barcode/scanner data). xml.sax.escape() does not remove
    them, and one such byte is enough to make the generated XLSX unreadable.
    Excel cells are also limited to 32,767 characters.
    """
    text = '' if value is None else str(value)
    text = ''.join(
        ch for ch in text
        if ch in ('\t', '\n', '\r')
        or 0x20 <= ord(ch) <= 0xD7FF
        or 0xE000 <= ord(ch) <= 0xFFFD
        or 0x10000 <= ord(ch) <= 0x10FFFF
    )
    return text[:max_chars]


def _xlsx_inline_cell(ref, value, style=0):
    text = _clean_xml_text(value)
    return f'<c r="{ref}" t="inlineStr" s="{style}"><is><t xml:space="preserve">{escape(text)}</t></is></c>'

def _xlsx_number_cell(ref, value, style=0):
    try:
        number = float(value)
    except Exception:
        number = 0.0
    if not math.isfinite(number):
        number = 0.0
    return f'<c r="{ref}" s="{style}"><v>{number}</v></c>'

def _safe_filename_component(value, fallback='Без имени', max_chars=50):
    text = str(value or '').strip()
    # Windows forbids these punctuation characters and all ASCII control bytes.
    # NUL is especially dangerous because pathlib/open() rejects embedded NUL.
    text = re.sub(r'[\x00-\x1f\x7f\\/:*?"<>|]+', '_', text)
    text = text[:max_chars].strip(' .')
    return text or fallback


def _save_invoice_xlsx_unlocked(inv):
    customer = str(inv.get('customer') or 'Без имени').strip() or 'Без имени'
    safe_customer = _safe_filename_component(customer)
    now = datetime.now()
    filename = f'{now.strftime("%Y-%m-%d_%H-%M-%S_%f")[:-3]}_{safe_customer}.xlsx'
    path = RECEIVED_DIR / filename
    base_stem, suffix = path.stem, path.suffix
    counter = 1
    while path.exists():
        path = RECEIVED_DIR / f'{base_stem}_{counter}{suffix}'
        counter += 1

    raw_items = inv.get('items')
    items = raw_items if isinstance(raw_items, list) else []
    rows = []
    for raw in items:
        if not isinstance(raw, dict):
            continue
        name = str(raw.get('name') or '')
        qty = safe_num(raw.get('qty'))
        price = safe_num(raw.get('price'))
        rows.append((name, qty, price, qty * price))

    total = inv.get('total')
    if total is None:
        total = sum(row[3] for row in rows)
    total = safe_num(total)

    styles = '''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="4">
    <font><sz val="11"/><name val="Calibri"/></font>
    <font><b/><sz val="16"/><name val="Calibri"/></font>
    <font><b/><sz val="11"/><name val="Calibri"/></font>
    <font><b/><color rgb="FFFFFFFF"/><sz val="11"/><name val="Calibri"/></font>
  </fonts>
  <fills count="3">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF0F2A4A"/><bgColor indexed="64"/></patternFill></fill>
  </fills>
  <borders count="2">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border><left style="thin"><color rgb="FFD1D5DB"/></left><right style="thin"><color rgb="FFD1D5DB"/></right><top style="thin"><color rgb="FFD1D5DB"/></top><bottom style="thin"><color rgb="FFD1D5DB"/></bottom><diagonal/></border>
  </borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="6">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="3" fillId="2" borderId="1" xfId="0" applyAlignment="1"><alignment horizontal="center"/></xf>
    <xf numFmtId="4" fontId="0" fillId="0" borderId="1" xfId="0"/>
    <xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="4" fontId="2" fillId="0" borderId="0" xfId="0"/>
  </cellXfs>
  <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>'''

    sheet_rows = []
    sheet_rows.append(f'<row r="1" ht="24" customHeight="1">{_xlsx_inline_cell("A1", "Накладная", 1)}</row>')
    sheet_rows.append(f'<row r="2">{_xlsx_inline_cell("A2", "Дата:")}{_xlsx_inline_cell("B2", inv.get("date") or now.strftime("%d.%m.%Y"))}</row>')
    sheet_rows.append(f'<row r="3">{_xlsx_inline_cell("A3", "Получатель:")}{_xlsx_inline_cell("B3", customer)}</row>')

    comment = '\n'.join(x for x in [str(inv.get('comment') or '').strip(), str(inv.get('debtSummary') or '').strip()] if x)
    if comment:
        sheet_rows.append(f'<row r="4">{_xlsx_inline_cell("A4", "Комментарий:")}{_xlsx_inline_cell("B4", comment)}</row>')
        header_row = 6
    else:
        header_row = 5

    header = ''.join([
        _xlsx_inline_cell(f'A{header_row}', 'Товар', 2),
        _xlsx_inline_cell(f'B{header_row}', 'Кол-во', 2),
        _xlsx_inline_cell(f'C{header_row}', 'Цена', 2),
        _xlsx_inline_cell(f'D{header_row}', 'Сумма', 2),
    ])
    sheet_rows.append(f'<row r="{header_row}" ht="22" customHeight="1">{header}</row>')

    row_num = header_row + 1
    for name, qty, price, line_sum in rows:
        cells = ''.join([
            _xlsx_inline_cell(f'A{row_num}', name),
            _xlsx_number_cell(f'B{row_num}', qty),
            _xlsx_number_cell(f'C{row_num}', price, 3),
            _xlsx_number_cell(f'D{row_num}', line_sum, 3),
        ])
        sheet_rows.append(f'<row r="{row_num}">{cells}</row>')
        row_num += 1

    total_row = row_num + 1
    sheet_rows.append(
        f'<row r="{total_row}">{_xlsx_inline_cell(f"C{total_row}", "Итого:", 4)}'
        f'{_xlsx_number_cell(f"D{total_row}", total, 5)}</row>'
    )

    sheet = f'''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <cols>
    <col min="1" max="1" width="42" customWidth="1"/>
    <col min="2" max="2" width="12" customWidth="1"/>
    <col min="3" max="4" width="16" customWidth="1"/>
  </cols>
  <sheetData>{''.join(sheet_rows)}</sheetData>
</worksheet>'''

    workbook = '''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="Накладная" sheetId="1" r:id="rId1"/></sheets>
</workbook>'''

    workbook_rels = '''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>'''

    root_rels = '''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>'''

    content_types = '''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>'''

    # Write to a temporary file first, then publish atomically. If Python/Windows
    # is interrupted mid-write, received/ will not contain a corrupt half-XLSX.
    tmp_path = path.with_suffix(path.suffix + '.tmp')
    try:
        with zipfile.ZipFile(tmp_path, 'w', zipfile.ZIP_DEFLATED) as z:
            z.writestr('[Content_Types].xml', content_types)
            z.writestr('_rels/.rels', root_rels)
            z.writestr('xl/workbook.xml', workbook)
            z.writestr('xl/_rels/workbook.xml.rels', workbook_rels)
            z.writestr('xl/worksheets/sheet1.xml', sheet)
            z.writestr('xl/styles.xml', styles)
        os.replace(tmp_path, path)
    finally:
        try:
            if tmp_path.exists():
                tmp_path.unlink()
        except Exception:
            pass

    return path


def save_invoice_xlsx(inv):
    # Serialize the short XLSX creation step so simultaneous taps cannot race
    # on filename selection or leave a partially written archive.
    with SAVE_LOCK:
        return _save_invoice_xlsx_unlocked(inv)


def server_health_payload():
    payload = {'ok': True, 'server_ready': True, 'version': APP_VERSION, 'secure_protocol': 1}
    try:
        payload.update({'printer_ready': True, 'printer': choose_printer()})
    except Exception as exc:
        payload.update({
            'printer_ready': False,
            'printer': None,
            'printer_error': str(exc),
            'printers': safe_list_printers(),
        })
    return payload


def server_home_page():
    from jaan_status import status_page
    return status_page()


class Handler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def _client_label(self):
        try:
            return f'{self.client_address[0]}:{self.client_address[1]}'
        except Exception:
            return 'unknown-client'

    def cors(self):
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type')
        self.send_header('Access-Control-Allow-Methods', 'POST,GET,OPTIONS')

    def json_response(self, code, obj):
        data = json.dumps(obj, ensure_ascii=False).encode('utf-8')
        self.send_response(code)
        self.cors()
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0')
        self.send_header('Pragma', 'no-cache')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Connection', 'close')
        self.send_header('Content-Length', str(len(data)))
        self.close_connection = True
        self.end_headers()
        try:
            self.wfile.write(data)
        except (BrokenPipeError, ConnectionResetError):
            write_log('Client disconnected while JSON response was being sent')

    def html_response(self, code, html):
        data = html.encode('utf-8')
        self.send_response(code)
        self.cors()
        self.send_header('Content-Type', 'text/html; charset=utf-8')
        self.send_header('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0')
        self.send_header('Pragma', 'no-cache')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Connection', 'close')
        self.send_header('Content-Length', str(len(data)))
        self.close_connection = True
        self.end_headers()
        try:
            self.wfile.write(data)
        except (BrokenPipeError, ConnectionResetError):
            write_log('Client disconnected while HTML response was being sent')

    def setup(self):
        super().setup()
        try:
            self.connection.settimeout(REQUEST_TIMEOUT_SECONDS)
            self.connection.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        except Exception:
            pass

    def handle(self):
        """Reject accidental HTTPS/TLS probes before the HTTP parser can stall.

        Safari/iOS may briefly try TLS even for an explicit local HTTP URL. The
        stock BaseHTTPRequestHandler then waits for a newline inside binary TLS
        data and can hit its socket timeout. A three-byte peek detects a TLS
        ClientHello (16 03 xx), closes it immediately and lets Safari retry HTTP.
        """
        try:
            self.connection.settimeout(FIRST_BYTE_TIMEOUT_SECONDS)
            first = self.connection.recv(3, socket.MSG_PEEK)
            if not first:
                return
            if len(first) >= 2 and first[0] == 0x16 and first[1] == 0x03:
                write_log(f'TLS probe rejected quickly from {self._client_label()} on HTTP port {PORT}')
                return
        except (socket.timeout, TimeoutError):
            write_log(f'Idle/preconnect socket closed from {self._client_label()}')
            return
        except (ConnectionResetError, OSError):
            return
        finally:
            try:
                self.connection.settimeout(REQUEST_TIMEOUT_SECONDS)
            except Exception:
                pass
        super().handle()

    def send_error(self, code, message=None, explain=None):
        # BaseHTTPRequestHandler may otherwise keep HTTP/1.1 error connections
        # alive until REQUEST_TIMEOUT_SECONDS. Safari opens speculative sockets,
        # so deterministic close is both faster and avoids misleading timeout logs.
        self.close_connection = True
        super().send_error(code, message, explain)

    def do_OPTIONS(self):
        self.send_response(204)
        self.cors()
        self.send_header('Connection', 'close')
        self.send_header('Content-Length', '0')
        self.close_connection = True
        self.end_headers()

    def do_GET(self):
        parsed = urlparse(self.path)

        if parsed.path == '/estimate-bridge':
            self.json_response(410, {'ok': False, 'error': 'Используйте защищённый расчёт JAAN Print 12.'})
            return

        if parsed.path == '/favicon.ico':
            self.send_response(204)
            self.send_header('Connection', 'close')
            self.send_header('Content-Length', '0')
            self.close_connection = True
            self.end_headers()
            return

        if parsed.path == '/test':
            self.html_response(200, server_home_page())
            return

        if parsed.path == '/':
            self.html_response(200, server_home_page())
            return

        if parsed.path == '/health':
            self.json_response(200, server_health_payload())
            return

        if parsed.path in ('/save-bridge', '/print-bridge'):
            self.html_response(200, bridge_page('/save-excel' if parsed.path == '/save-bridge' else '/print'))
            return

        self.send_error(404)

    def do_POST(self):
        path = urlparse(self.path).path
        if path not in ('/print', '/save-excel', '/estimate'):
            self.send_error(404)
            return

        started = time.perf_counter()
        try:
            try:
                n = int(self.headers.get('Content-Length', '0'))
            except (TypeError, ValueError):
                self.json_response(400, {'ok': False, 'error': 'Некорректный Content-Length', 'version': APP_VERSION})
                return
            if n <= 0:
                self.json_response(400, {'ok': False, 'error': 'Пустой запрос', 'version': APP_VERSION})
                return
            if n > MAX_BODY_BYTES:
                self.json_response(413, {'ok': False, 'error': 'Накладная слишком большая', 'version': APP_VERSION})
                return
            try:
                raw = self.rfile.read(n)
            except (socket.timeout, TimeoutError):
                write_log(f'POST {path} body timeout from {self._client_label()} after {REQUEST_TIMEOUT_SECONDS}s')
                self.json_response(408, {'ok': False, 'error': 'Телефон слишком долго передавал данные. Повторите попытку.', 'version': APP_VERSION})
                return
            if len(raw) != n:
                self.json_response(400, {'ok': False, 'error': 'Запрос оборвался во время передачи данных', 'version': APP_VERSION})
                return
            try:
                inv = json.loads(raw.decode('utf-8'))
            except (UnicodeDecodeError, json.JSONDecodeError):
                self.json_response(400, {'ok': False, 'error': 'Некорректные данные накладной', 'version': APP_VERSION})
                return
            if not isinstance(inv, dict):
                self.json_response(400, {'ok': False, 'error': 'Ожидался объект накладной', 'version': APP_VERSION})
                return
            try:
                inv = secure_printer().open(inv, path)
            except ValueError as exc:
                self.json_response(403, {'ok': False, 'error': str(exc), 'version': APP_VERSION})
                return

            if inv.get('format') == 'jaan-catalogue-pdf-v1':
                if path != '/print':
                    self.json_response(400, {'ok': False, 'error': 'Каталог PDF поддерживает только печать.', 'version': APP_VERSION})
                    return
                try:
                    with PRINT_LOCK:
                        printer = choose_printer()
                        pages = print_catalogue(inv, printer)
                except ValueError as exc:
                    self.json_response(400, {'ok': False, 'error': str(exc), 'version': APP_VERSION})
                    return
                elapsed = (time.perf_counter() - started) * 1000
                print(f'НАПЕЧАТАН КАТАЛОГ А4 -> {printer}; {pages} стр.', flush=True)
                write_log(f'CATALOGUE PRINT OK -> {printer}; {pages} pages; {n} bytes; {elapsed:.0f} ms')
                self.json_response(200, {'ok': True, 'printer': printer, 'pages': pages, 'version': APP_VERSION, 'elapsed_ms': round(elapsed)})
                return

            raw_items = inv.get('items')
            if not isinstance(raw_items, list) or not raw_items:
                self.json_response(400, {'ok': False, 'error': 'В накладной нет позиций', 'version': APP_VERSION})
                return
            if len(raw_items) > 1000:
                self.json_response(413, {'ok': False, 'error': 'Слишком много позиций в накладной', 'version': APP_VERSION})
                return

            if path == '/estimate':
                with PRINT_LOCK:
                    result = estimate_invoice(inv, choose_printer())
                self.json_response(200, {'ok': True, **result, 'version': APP_VERSION})
                return

            if path == '/save-excel':
                saved = save_invoice_xlsx(inv)
                print(f'СОХРАНЕНО XLSX -> {saved}', flush=True)
                elapsed = (time.perf_counter() - started) * 1000
                write_log(f'SAVE XLSX OK; {n} bytes; {elapsed:.0f} ms')
                self.json_response(200, {'ok': True, 'file': 'Excel сохранён в received', 'version': APP_VERSION, 'elapsed_ms': round(elapsed)})
                return

            with PRINT_LOCK:
                printer = choose_printer()
                print_invoice(inv, printer)
            elapsed = (time.perf_counter() - started) * 1000
            print(f'НАПЕЧАТАНО -> {printer}', flush=True)
            write_log(f'PRINT OK -> {printer}; {n} bytes; {elapsed:.0f} ms')
            self.json_response(200, {'ok': True, 'printer': printer, 'version': APP_VERSION, 'elapsed_ms': round(elapsed)})
        except (BrokenPipeError, ConnectionResetError) as e:
            write_log(f'Client disconnected during {path}: {e}')
        except Exception as e:
            label = {'/save-excel':'ОШИБКА СОХРАНЕНИЯ /save-excel','/estimate':'ОШИБКА РАСЧЁТА /estimate'}.get(path,'ОШИБКА ПЕЧАТИ /print')
            log_exception(label, e)
            payload = {'ok': False, 'error': str(e), 'version': APP_VERSION}
            if path == '/print':
                payload['printers'] = safe_list_printers()
            self.json_response(500, payload)

    def log_message(self, fmt, *args):
        msg = f'[{datetime.now().strftime("%H:%M:%S")}] ' + fmt % args
        print(msg, flush=True)
        write_log(msg)

def local_ip():
    """Best-effort active private IPv4 address for the LAN.

    Prefer the address selected by the Windows routing table, then fall back to
    hostname addresses. Never advertise loopback/APIPA/public addresses via
    mDNS. This keeps jaan-print.local from pointing at an unusable adapter after
    network/VPN changes.
    """
    candidates = []

    def add_candidate(value):
        try:
            ip = ipaddress.ip_address(str(value))
            if ip.version == 4 and ip.is_private and not ip.is_loopback and not ip.is_link_local:
                text = str(ip)
                if text not in candidates:
                    candidates.append(text)
        except ValueError:
            pass

    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        # UDP connect does not send application data; it asks the OS which local
        # interface would be used for the default route.
        s.connect(('1.1.1.1', 80))
        add_candidate(s.getsockname()[0])
    except OSError:
        pass
    finally:
        s.close()

    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET, socket.SOCK_DGRAM):
            add_candidate(info[4][0])
    except OSError:
        pass

    return candidates[0] if candidates else '127.0.0.1'



class MDNSManager:
    """Keep jaan-print.local advertised even after Wi-Fi reconnects.

    The old implementation registered mDNS only once when Python started.
    On Windows a Wi-Fi adapter can briefly disconnect/reconnect (lid close,
    router reconnect, DHCP renewal, power management), while the HTTP server
    itself keeps running. In that case the old Zeroconf socket may become stale.

    This manager:
    - binds Zeroconf explicitly to the current LAN IPv4 address;
    - detects IP/interface changes;
    - recreates Zeroconf after a reconnect;
    - periodically refreshes the service announcement.
    """

    def __init__(self):
        self.zc = None
        self.info = None
        self.ip = None
        self._stop = threading.Event()
        self._thread = None
        self._last_announce = 0.0

    def _shutdown_zeroconf(self):
        zc, info = self.zc, self.info
        self.zc = None
        self.info = None
        self.ip = None

        if zc is not None:
            try:
                if info is not None:
                    zc.unregister_service(info)
            except Exception as e:
                write_log(f"mDNS unregister warning: {e}")
            try:
                zc.close()
            except Exception as e:
                write_log(f"mDNS close warning: {e}")

    def _register(self, ip):
        if not ip or ip.startswith('127.'):
            raise RuntimeError('Нет активного LAN IPv4 для mDNS')

        import socket as _socket

        # Bind specifically to the active Wi-Fi/LAN IP. This is more reliable
        # on Windows machines that also have virtual/disconnected adapters.
        zc = Zeroconf(interfaces=[ip], ip_version=IPVersion.V4Only)
        info = ServiceInfo(
            "_http._tcp.local.",
            "JAAN Print._http._tcp.local.",
            addresses=[_socket.inet_aton(ip)],
            port=PORT,
            properties={
                b"path": b"/",
                b"app": b"JAAN Print",
            },
            server="jaan-print.local.",
        )

        zc.register_service(info, allow_name_change=False)

        self.zc = zc
        self.info = info
        self.ip = ip
        self._last_announce = time.time()

        print(f'mDNS: jaan-print.local -> {ip}', flush=True)
        write_log(f'mDNS registered: jaan-print.local -> {ip}')

    def _restart(self, ip):
        self._shutdown_zeroconf()
        try:
            self._register(ip)
            return True
        except Exception as e:
            write_log(f"mDNS startup warning: {e}")
            print(f"mDNS warning: {e}", flush=True)
            self._shutdown_zeroconf()
            return False

    def _monitor(self):
        while not self._stop.wait(10):
            try:
                current_ip = local_ip()

                # No usable LAN address: keep mDNS paused. This check must run
                # before the generic "registration missing -> retry" branch;
                # otherwise, after self.ip becomes 127.0.0.1, the next monitor
                # cycle would call _restart(127.0.0.1) every 10 seconds again.
                if not current_ip or current_ip.startswith('127.'):
                    if self.zc is not None or self.info is not None:
                        write_log(f'mDNS network change: {self.ip} -> {current_ip} (no LAN, mDNS paused)')
                        self._shutdown_zeroconf()
                    self.ip = current_ip
                    continue

                # Wi-Fi reconnected or DHCP address changed.
                if current_ip != self.ip:
                    write_log(f'mDNS network change: {self.ip} -> {current_ip}')
                    self._restart(current_ip)
                    continue

                # If registration previously failed while a real LAN address
                # exists, retry automatically.
                if self.zc is None or self.info is None:
                    self._restart(current_ip)
                    continue

                # Refresh the announcement periodically. Zeroconf normally does
                # this itself, but an explicit refresh helps after Windows
                # adapter/power-state transitions.
                if time.time() - self._last_announce >= 60:
                    try:
                        self.zc.update_service(self.info)
                        self._last_announce = time.time()
                    except Exception as e:
                        write_log(f'mDNS refresh warning: {e}')
                        self._restart(current_ip)

            except Exception as e:
                write_log(f'mDNS monitor warning: {e}')

    def start(self):
        ip = local_ip()
        if ip and not ip.startswith('127.'):
            self._restart(ip)
        else:
            self.ip = ip
            write_log('mDNS paused at startup: no active LAN IPv4')
        self._thread = threading.Thread(
            target=self._monitor,
            name='JAAN-mDNS-monitor',
            daemon=True,
        )
        self._thread.start()
        return self

    def close(self):
        self._stop.set()
        if self._thread is not None and self._thread.is_alive():
            self._thread.join(timeout=2)
        self._shutdown_zeroconf()



def cloud_printer_description():
    addresses = [f'http://jaan-print.local:{PORT}', f'http://{local_ip()}:{PORT}']
    try:
        printer = choose_printer()
        return {'addresses': addresses, 'printer': printer, 'ready': True}
    except Exception as exc:
        return {'addresses': addresses, 'ready': False, 'error': str(exc)[:300]}


def estimate_from_cloud(packet):
    from jaan_cloud_estimate import validate_invoice
    inv = validate_invoice(secure_printer().open(packet, '/estimate'))
    if not PRINT_LOCK.acquire(timeout=8):
        raise RuntimeError('Принтер занят. Повторите расчёт после завершения печати.')
    try:
        printer = choose_printer()
        return {**estimate_invoice(inv, printer), 'printer': printer}
    finally:
        PRINT_LOCK.release()


class RobustHTTPServer(ThreadingHTTPServer):
    daemon_threads = False
    block_on_close = True
    allow_reuse_address = True
    request_queue_size = 32

    def handle_error(self, request, client_address):
        exc = sys.exc_info()[1]
        log_exception(f'Ошибка обработчика клиента {client_address}', exc)

    draining = False
    session = None

    def service_actions(self):
        if self.session and not self.draining and (self.session / 'drain').is_file():
            self.draining = True
            threading.Thread(target=self.shutdown, daemon=True).start()

    def serve(self, session):
        self.session = session
        if session:
            # The socket is bound but no job can be processed during probation.
            ready = session / 'version'
            ready.write_text(APP_VERSION, encoding='ascii')
            os.replace(ready, session / 'ready')
            until = time.monotonic() + 55
            while not (session / 'serve').is_file():
                if time.monotonic() >= until:
                    raise RuntimeError('Launcher timed out')
                time.sleep(.1)
        self.serve_forever(poll_interval=.5)


def main():
    print('=' * 58)
    print(f'JAAN PRINT SERVER v{APP_VERSION} — Pantum BP2300 USB — A5 on half A4')
    print('=' * 58)
    printers = safe_list_printers()
    print('Принтеры Windows:')
    if printers:
        for p in printers:
            print('  -', p)
    else:
        print('  (список недоступен или принтеры не найдены)')
    try:
        selected = choose_printer()
        print(f'\nВЫБРАН ПРИНТЕР: {selected}')
    except Exception as e:
        print(f'\nВНИМАНИЕ: {e}')
    ip = local_ip()
    print('\nКЛЮЧ ПОДКЛЮЧЕНИЯ ТЕЛЕФОНА (не передавайте посторонним):')
    print(secure_printer().pairing_code)
    print(f'\nАдрес сервера: http://{ip}:{PORT}')
    mdns = MDNSManager().start()
    relay = None
    try:
        from jaan_cloud_estimate import start_worker
        relay = start_worker(cloud_printer_description, estimate_from_cloud, lambda message: (print(message, flush=True), write_log(message)))
    except Exception:
        print('Облачный расчёт не запущен. Проверьте комплект файлов Windows.', flush=True)
    print(f'Проверка в браузере: http://{ip}:{PORT}')
    print(f'Постоянное имя: http://jaan-print.local:{PORT}')

    print('\nНе закрывайте это окно во время работы.')
    print(f'Лог сервера: {LOG_FILE}')
    print('=' * 58, flush=True)
    printer_for_log = selected if 'selected' in locals() else 'unknown'
    write_log(f'JAAN Print v{APP_VERSION}; Server starting on {HOST}:{PORT}; IP={ip}; printer={printer_for_log}')

    session = Path(os.environ['JAAN_SESSION']) if os.environ.get('JAAN_SESSION') else None
    status = 0
    try:
        # server_close waits for accepted print and Excel jobs, even on update.
        with RobustHTTPServer((HOST, PORT), Handler) as server:
            server.serve(session)
            if server.draining:
                status = 42
    except KeyboardInterrupt:
        write_log('Server stopped by user (Ctrl+C)')
    except Exception as exc:
        log_exception('Ошибка сервера', exc)
        status = 1

    try:
        if relay:
            relay.close()
        mdns.close()
    except Exception as e:
        write_log(f'mDNS final cleanup warning: {e}')


    return status


if __name__ == '__main__':
    sys.exit(main())
