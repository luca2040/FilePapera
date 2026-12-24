# uWSGI has to be compiled, but the compiler is not needed in the final image
FROM python:3.12-slim-bookworm AS build

RUN apt-get update && apt-get install -y --no-install-recommends build-essential
COPY requirements.txt .
RUN pip install --no-cache-dir --prefix=/install -r requirements.txt


FROM python:3.12-slim-bookworm

COPY --from=build /install /usr/local

WORKDIR /app
COPY . /app

# The server can write only in the uploads folder, and where it builds the scripts and
# styles. The id is the one of the first user of most Linux systems.
# The copied files keep their permissions, which may not let other users read them
RUN chmod -R a+rX /app \
    && useradd --uid 1000 --no-create-home --shell /usr/sbin/nologin filepapera \
    && mkdir -p /app/app/static/gen /app/uploads \
    && chown filepapera:filepapera /app/app/static/gen /app/uploads
USER filepapera

EXPOSE 8080

# Run through bash: in development ./flask is mounted over /app, so the script
# may not be executable
CMD ["bash", "/app/entrypoint.sh"]
