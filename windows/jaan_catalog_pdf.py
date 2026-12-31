"""Print the locally generated catalogue PDF with the existing Windows printer.

Parsing/rendering uses PDFium without the JavaScript/XFA build. No files are saved.
Windows DC and drawing are injected, allowing tests without an actual printer.
"""
import base64
import binascii

MAX_PDF_BYTES = 1500000
MAX_PAGES = 200


def open_catalogue_pdf(payload):
    if not isinstance(payload, dict) or payload.get('format') != 'jaan-catalogue-pdf-v1':
        raise ValueError('Неизвестный формат каталога.')
    encoded = payload.get('pdf')
    if not isinstance(encoded, str) or not encoded or len(encoded) > MAX_PDF_BYTES * 4 // 3 + 8:
        raise ValueError('Некорректный или слишком большой PDF каталога.')
    try:
        raw = base64.b64decode(encoded, validate=True)
    except (ValueError, binascii.Error):
        raise ValueError('Некорректная кодировка PDF каталога.') from None
    if not raw.startswith(b'%PDF-') or not 16 <= len(raw) <= MAX_PDF_BYTES:
        raise ValueError('Ожидался корректный PDF каталога.')
    try:
        import pypdfium2 as pdfium
    except ImportError:
        raise RuntimeError('Для печати каталога запустите обновлённый JAAN Print Server.bat: он установит pypdfium2.') from None
    try:
        document = pdfium.PdfDocument(raw)
    except Exception:
        raise ValueError('Не удалось прочитать PDF каталога.') from None
    try:
        if not 1 <= len(document) <= MAX_PAGES:
            raise ValueError('Для печати выберите каталог от 1 до 200 страниц.')
        for index in range(len(document)):
            width, height = document.get_page_size(index)
            if abs(width - 210 * 72 / 25.4) > 2 or abs(height - 297 * 72 / 25.4) > 2:
                raise ValueError('Все страницы каталога должны быть А4 в книжной ориентации.')
        return document
    except Exception:
        document.close()
        raise


def print_catalogue_pdf(payload, printer_name, make_dc, draw_image, horzres, vertres):
    document = open_catalogue_pdf(payload)
    dc = None
    started = False
    try:
        dc = make_dc()
        dc.CreatePrinterDC(printer_name)
        width, height = dc.GetDeviceCaps(horzres), dc.GetDeviceCaps(vertres)
        if width < 1 or height <= width:
            raise RuntimeError('Выберите книжную ориентацию А4 в настройках принтера Windows.')
        dc.StartDoc('Jaan - Catalogue A4')
        started = True
        for index in range(len(document)):
            page = document[index]
            bitmap = image = None
            try:
                bitmap = page.render(scale=200 / 72)
                image = bitmap.to_pil().convert('RGB')
                dc.StartPage()
                scale = min(width / image.width, height / image.height)
                target_w, target_h = round(image.width * scale), round(image.height * scale)
                left, top = (width - target_w) // 2, (height - target_h) // 2
                draw_image(image, dc, (left, top, left + target_w, top + target_h))
                dc.EndPage()
            finally:
                if image is not None:
                    image.close()
                if bitmap is not None:
                    bitmap.close()
                page.close()
        dc.EndDoc()
        started = False
        return len(document)
    except Exception:
        if started:
            try:
                dc.AbortDoc()
            except Exception:
                pass
        raise
    finally:
        if dc is not None:
            try:
                dc.DeleteDC()
            except Exception:
                pass
        document.close()
