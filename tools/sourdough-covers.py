from pathlib import Path
from PIL import Image, ImageDraw, ImageFont, ImageCms

root = Path(__file__).resolve().parents[1] / 'docs/editorial/youtube'
fonts = Path('/System/Library/Fonts/Supplemental')
titles = {
    'en': ('Still fermented', 'after baking?'),
    'ru': ('Что остаётся', 'от закваски', 'после печи?'),
    'es': ('¿Sigue fermentado', 'después de', 'hornearlo?'),
    'vi': ('Nướng rồi vẫn là', 'bánh lên men?'),
}
paper, ink, teal = '#F6F2E9', '#19332F', '#146658'
profile = ImageCms.ImageCmsProfile(ImageCms.createProfile('sRGB')).tobytes()
with Image.open(root / 'sourdough-thumbnail.jpg') as photo:
    right_tile = photo.crop((350, 0, 918, 720))
for language, lines in titles.items():
    cover = Image.new('RGB', (1280, 720), paper)
    cover.paste(right_tile, (712, 0))
    draw = ImageDraw.Draw(cover)
    draw.text((48, 64), 'MICROBIOME FRIENDLY', font=ImageFont.truetype(str(fonts/'Arial Bold.ttf'), 30), fill=teal)
    for size in range(88, 44, -1):
        font = ImageFont.truetype(str(fonts/'Georgia.ttf'), size)
        if max(draw.textlength(line, font=font) for line in lines) <= 626:
            break
    first_baseline = 188 if len(lines) == 3 else 280
    for n, line in enumerate(lines):
        draw.text((48, first_baseline + n * (size + 15)), line, font=font, fill=teal if n == len(lines)-1 else ink, anchor='ls')
    name = root / f'sourdough-poster-{language}.jpg'
    cover.save(name, quality=94, subsampling=0, icc_profile=profile)
