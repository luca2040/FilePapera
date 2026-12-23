"""Names of files and folders are stored on disk encoded in base64, so that any name
sent by a client is safe to use. Changing the encoding would make the files that are
already stored unreadable."""

import base64


def encode_name(name: str) -> str:
    encoded = base64.urlsafe_b64encode(name.encode("utf-8")).decode("ascii")
    return encoded.replace("=", "~")


def decode_name(encoded_name: str) -> str:
    """Raises a ValueError if the name was not created by encode_name"""
    name = base64.urlsafe_b64decode(encoded_name.replace("~", "=")).decode("utf-8")

    # The decoder ignores the characters that it doesn't know
    if encode_name(name) != encoded_name:
        raise ValueError(f"Not an encoded name: {encoded_name}")

    return name
