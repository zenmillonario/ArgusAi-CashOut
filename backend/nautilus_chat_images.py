"""Bounded raster images for authenticated Nautilus room chat.

Keep the binary out of the polled message metadata. Decode and re-encode
every upload to strip metadata, active content and appended bytes.
"""
from base64 import b64decode
from binascii import Error as Base64Error
from io import BytesIO
from PIL import Image, ImageOps, UnidentifiedImageError

MAX_INPUT = 1024 * 1024
MAX_OUTPUT = 640 * 1024
MAX_IMAGE_REQUEST = 4 * ((MAX_INPUT + 2) // 3) + 8192
MAX_PIXELS = 12_000_000
MAX_SIDE = 1920
MIMES = {"data:image/png;base64,": "PNG", "data:image/jpeg;base64,": "JPEG",
         "data:image/webp;base64,": "WEBP"}

class RoomImageError(ValueError):
    pass

def prepare_room_image(value):
    """Return a single bounded WebP raster; never retain the uploaded bytes."""
    if not isinstance(value, str):
        raise RoomImageError("Attach a PNG, JPEG or WebP image.")
    prefix = next((p for p in MIMES if value.startswith(p)), None)
    if prefix is None:
        raise RoomImageError("Attach a PNG, JPEG or WebP image.")
    encoded = value[len(prefix):]
    if not encoded or len(encoded) > 4 * ((MAX_INPUT + 2) // 3):
        raise RoomImageError("The image is too large. Try a smaller screenshot.")
    try:
        raw = b64decode(encoded, validate=True)
        if not raw or len(raw) > MAX_INPUT:
            raise RoomImageError("The image is too large. Try a smaller screenshot.")
        with Image.open(BytesIO(raw), formats=("PNG", "JPEG", "WEBP")) as source:
            if source.format != MIMES[prefix] or getattr(source, "n_frames", 1) != 1:
                raise RoomImageError("Attach one non-animated image in its original format.")
            if source.width <= 0 or source.height <= 0 or source.width * source.height > MAX_PIXELS:
                raise RoomImageError("The image dimensions are too large.")
            source.load()
            picture = ImageOps.exif_transpose(source).convert("RGBA")
            picture.thumbnail((MAX_SIDE, MAX_SIDE), Image.Resampling.LANCZOS)
            # Neutral dark background for transparent chart annotations.
            canvas = Image.new("RGB", picture.size, (9, 24, 33))
            canvas.paste(picture, mask=picture.getchannel("A"))
            for quality in (90, 83, 75, 65):
                output = BytesIO()
                canvas.save(output, format="WEBP", quality=quality, method=3)
                if 0 < output.tell() <= MAX_OUTPUT:
                    return output.getvalue()
            raise RoomImageError("This image is too detailed to share. Try a smaller screenshot.")
    except RoomImageError:
        raise
    except (Base64Error, UnicodeError, ValueError, TypeError, OSError,
            UnidentifiedImageError, Image.DecompressionBombError) as exc:
        raise RoomImageError("The image is invalid or cannot be decoded.") from exc
