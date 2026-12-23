# uWSGI has to be compiled, but the compiler is not needed in the final image
FROM python:3.12-slim-bookworm AS build

RUN apt-get update && apt-get install -y --no-install-recommends build-essential
COPY requirements.txt .
RUN pip install --no-cache-dir --prefix=/install -r requirements.txt


FROM python:3.12-slim-bookworm

COPY --from=build /install /usr/local

WORKDIR /app
COPY . /app

EXPOSE 8080

# Run through bash: in development ./flask is mounted over /app, so the script
# may not be executable
CMD ["bash", "/app/entrypoint.sh"]
