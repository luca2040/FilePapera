FROM python:3.12.10-slim-bookworm

WORKDIR /app
ADD . /app

RUN apt-get update && apt-get install -y build-essential libpcre3-dev
RUN pip install -r requirements.txt

# Run through bash: in development ./flask is mounted over /app, so the script
# may not be executable
CMD ["bash", "/app/entrypoint.sh"]