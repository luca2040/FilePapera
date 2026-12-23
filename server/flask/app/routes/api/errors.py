from typing import Optional


class ApiError(Exception):
    """An error to show to the client.
    The type lets the UI choose the right message, when an endpoint has more than one"""

    def __init__(self, message: str, status: int = 400, type: Optional[int] = None):
        super().__init__(message)
        self.message = message
        self.status = status
        self.type = type

    def to_response(self):
        body = {"error": self.message}
        if self.type is not None:
            body["type"] = self.type
        return body, self.status
