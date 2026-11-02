from pathlib import Path

from PIL import Image, ImageOps


ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "references" / "normandy-avatar.png"
DESTINATION = ROOT / "packaging" / "msix" / "Assets"


def square(source: Image.Image, size: int) -> Image.Image:
    side = min(source.width, source.height)
    top = max(0, min(source.height - side, int(source.height * 0.2)))
    crop = source.crop(
        ((source.width - side) // 2, top, (source.width + side) // 2, top + side)
    )
    return ImageOps.fit(crop, (size, size), method=Image.Resampling.LANCZOS)


def main() -> None:
    DESTINATION.mkdir(parents=True, exist_ok=True)
    source = Image.open(SOURCE).convert("RGBA")
    square(source, 50).save(DESTINATION / "StoreLogo.png")
    square(source, 150).save(DESTINATION / "Square150x150Logo.png")
    square(source, 44).save(DESTINATION / "Square44x44Logo.png")

    tile = Image.new("RGBA", (310, 150), "#06101D")
    portrait = ImageOps.fit(
        source, (132, 150), method=Image.Resampling.LANCZOS, centering=(0.5, 0.25)
    )
    tile.alpha_composite(portrait, (178, 0))
    tile.save(DESTINATION / "Wide310x150Logo.png")


if __name__ == "__main__":
    main()
