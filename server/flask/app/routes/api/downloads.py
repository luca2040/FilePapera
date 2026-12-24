from typing import Iterable
from urllib.parse import quote
from flask import Response


def without_buffering(response: Response) -> Response:
    """Tells nginx to send the data at the speed of the client. Normally it reads up to
    1GB in advance, and then nothing for so long that the download is interrupted"""
    response.headers["X-Accel-Buffering"] = "no"
    return response


def stream_attachment(
    blocks: Iterable[bytes], size: int, name: str, mimetype: str
) -> Response:
    """For what is not simply a file on disk, or needs to know when the download ends"""
    response = Response(
        blocks,
        headers={
            "Content-Disposition": f"attachment; filename*=UTF-8''{quote(name)}",
            "Content-Length": size,
        },
        mimetype=mimetype,
    )
    return without_buffering(response)
