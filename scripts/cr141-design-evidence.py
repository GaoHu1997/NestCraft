"""生成 CR-141 v4 设计截图的联系图与原生滚动条像素证据，不修改原图。"""
from pathlib import Path
import hashlib
import json
from PIL import Image, ImageDraw, ImageFont

output = Path('docs/Test/cr141/v4-design')
results = json.loads((output / 'results.json').read_text(encoding='utf-8'))
font = ImageFont.truetype('C:/Windows/Fonts/consola.ttf', 14)
evidence = {'version': results['version'], 'resources': results['resources'], 'scrollbars': [], 'contacts': [], 'screenshots': []}
for item in results['screenshots']:
    file = output / item['file']
    evidence['screenshots'].append({**item, 'sha256': hashlib.sha256(file.read_bytes()).hexdigest()})

for width in (1440, 390):
    for theme in ('light', 'dark'):
        color = (164, 171, 181) if theme == 'light' else (125, 135, 148)
        records = [item for item in results['results'] if item['name'] == 'UI-SCROLL-001' and item['width'] == width and item['theme'] == theme]
        for record in records:
            name = record['container']
            pixels = {}
            rect = record['continuous']['rect']
            for step in ('idle', 'active', 'continuous', 'stopped'):
                file = output / f'design-{width}-{theme}-{name}-{step}.png'
                with Image.open(file) as image:
                    rgb = image.convert('RGB')
                    left = max(0, int(rect['x'] + rect['width'] - 15))
                    top = max(0, int(rect['y']))
                    right = min(rgb.width, int(rect['x'] + rect['width']))
                    bottom = min(rgb.height, int(rect['y'] + rect['height']))
                    crop = rgb.crop((left, top, right, bottom))
                    pixels[step] = sum(pixel == color for pixel in crop.get_flattened_data())
            passed = pixels['idle'] == 0 and pixels['active'] > 0 and pixels['continuous'] > 0 and pixels['stopped'] == 0
            evidence['scrollbars'].append({'width': width, 'theme': theme, 'container': name, 'thumbColor': color, 'pixels': pixels, 'status': 'passed' if passed else 'failed'})

        for start in range(0, len(records), 4):
            batch = records[start:start + 4]
            canvas = Image.new('RGB', (1000, 205 * len(batch)), (225, 229, 235))
            draw = ImageDraw.Draw(canvas)
            for row, record in enumerate(batch):
                name = record['container']
                rect = record['continuous']['rect']
                for column, step in enumerate(('idle', 'active', 'continuous', 'stopped')):
                    with Image.open(output / f'design-{width}-{theme}-{name}-{step}.png') as image:
                        left = max(0, int(rect['x'] + rect['width'] - 32))
                        top = max(0, int(rect['y']))
                        crop = image.crop((left, top, min(image.width, int(rect['x'] + rect['width'])), min(image.height, int(rect['y'] + rect['height']))))
                        crop.thumbnail((80, 172))
                        x, y = column * 250, row * 205
                        draw.text((x + 4, y + 3), f'{name} {step}', font=font, fill=(20, 30, 50))
                        canvas.paste(crop, (x + 8, y + 28))
            filename = f'contact-scrollbars-{width}-{theme}-{start // 4 + 1:02}.png'
            canvas.save(output / filename)
            evidence['contacts'].append({'file': filename, 'kind': 'scrollbar-sequence', 'width': width, 'theme': theme, 'containers': [item['container'] for item in batch]})

        names = [
            'pending', 'approval-submitting', 'approval-complete-draft-restored', 'approval-denied-draft-restored',
            'concurrent', 'concurrent-second', 'concurrent-settled', 'server-pending', 'server-result', 'server-denied',
            'server-error', 'server-revoked', 'background-away', 'models', 'models-first-configured-default',
            'models-invalid', 'models-no-levels', 'models-disabled', 'models-save-failed', 'models-stable-route',
            'title', 'title-pending', 'title-save-failed', 'title-manual-retained', 'logos', 'logos-difference',
            'fallback', 'save-failed', 'artifact', 'artifact-preview', 'artifact-denied-export',
        ]
        source_files = {item['file'] for item in results['screenshots']}
        files = [output / f'design-{width}-{theme}-{name}.png' for name in names if f'design-{width}-{theme}-{name}.png' in source_files]
        columns, per_page = (2, 4) if width == 1440 else (3, 6)
        thumbnail_width = 720 if width == 1440 else 390
        thumbnail_height = 450 if width == 1440 else 844
        for start in range(0, len(files), per_page):
            batch = files[start:start + per_page]
            rows = (len(batch) + columns - 1) // columns
            canvas = Image.new('RGB', (columns * thumbnail_width, rows * (thumbnail_height + 30)), (235, 238, 242))
            draw = ImageDraw.Draw(canvas)
            for index, file in enumerate(batch):
                x, y = index % columns * thumbnail_width, index // columns * (thumbnail_height + 30)
                draw.text((x + 6, y + 5), file.stem.replace('design-', ''), fill=(20, 30, 50), font=font)
                with Image.open(file) as image:
                    canvas.paste(image.resize((thumbnail_width, thumbnail_height)), (x, y + 30))
            filename = f'contact-scenes-{width}-{theme}-{start // per_page + 1:02}.jpg'
            canvas.save(output / filename, quality=94)
            evidence['contacts'].append({'file': filename, 'kind': 'key-scenes', 'width': width, 'theme': theme, 'sources': [file.name for file in batch]})

evidence['scrollbarPassCount'] = sum(item['status'] == 'passed' for item in evidence['scrollbars'])
(output / 'evidence-manifest.json').write_text(json.dumps(evidence, indent=2, ensure_ascii=False), encoding='utf-8')
print(json.dumps({'scrollbars': len(evidence['scrollbars']), 'passed': evidence['scrollbarPassCount'], 'screenshots': len(evidence['screenshots']), 'contacts': len(evidence['contacts'])}, ensure_ascii=False))
if evidence['scrollbarPassCount'] != len(evidence['scrollbars']):
    raise SystemExit(1)
