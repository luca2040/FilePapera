<p align="center">
<img src="https://github.com/user-attachments/assets/7fd9bd1e-904c-4380-b5d0-d02d40ba9cfc" 
        alt="FilePapera"
        style="display: block; margin: 0 auto" />
</p>

## Simple file upload server

This is a file upload server where you can upload files.

[Example](https://github.com/user-attachments/assets/032156b3-efc5-430f-9422-d975f5efb780)

It also supports uploading multiple files at once, uploading folders and uploading files and folders by drag-and-drop.<br/>
When a dropped folder is already on the server, and there it has other files too, it can be synced: the files are replaced, and when everything is uploaded the ones that are not in the new folder are deleted.<br/>

Files can be selected and moved with the mouse, by touch (long press to select) or with the keyboard: press `?` to see all the shortcuts.

---

File preview is supported for the most used file types like images, videos, audio, PDF, text files, programming languages, markdown. Text files can also be created and edited:

![Example](https://github.com/user-attachments/assets/23240c12-9cec-4eeb-8768-9441c3dabf1b)

A file or folder can be sent to somebody without an account with a public link, that works for only one download. The files can also be opened as a disk of the computer, with [WebDAV](#webdav).

## Usage

You can run this server by using the docker image.<br/>
The uploads folder path can be configured in the `compose.yml` file.<br/><br/>
`compose.yml`:<br/>

```yaml
version: "3.7"

services:
  upload_server:
    image: ghcr.io/luca2040/filepapera:latest
    pull_policy: always
    container_name: upload_server
    restart: always
    env_file:
      - ./config/.env
    environment:
      - ENV=production
    volumes:
      - ./uploads:/app/uploads:rw
    expose:
      - 8080

  nginx:
    image: nginx:latest
    container_name: nginx
    restart: always
    ports:
      - 80:80
      # For HTTPS:
      # - 443:443
    volumes:
      - ./config/nginx.conf:/etc/nginx/nginx.conf:ro
      # For HTTPS:
      # - ./certs:/etc/nginx/certs:ro
```

`config/nginx.conf`:<br/>

```nginx
events{}

http{

    # Limit the login attempts of each client, to slow down who tries to guess the password.
    # Only POST requests are counted, because an empty key is ignored
    map $request_method $login_attempt {
        default "";
        POST    $binary_remote_addr;
    }
    limit_req_zone $login_attempt zone=login:1m rate=10r/m;
    limit_req_status 429;

    server {

        listen 80;

        # HTTPS: to use it, remove the # from the lines below and follow the README
        # listen 443 ssl;
        # ssl_certificate /etc/nginx/certs/fullchain.pem;
        # ssl_certificate_key /etc/nginx/certs/privkey.pem;
        # if ($scheme = http) { return 301 https://$host$request_uri; }

        # Files are uploaded in chunks, so this doesn't limit their size
        client_max_body_size 20M;

        location / {
            include uwsgi_params;
            uwsgi_pass upload_server:8080;
        }

        location = /download {
            # Wait for the downloads that are paused. The default is 1 minute
            send_timeout 1h;
            include uwsgi_params;
            uwsgi_pass upload_server:8080;
        }

        # The public links
        location /share/ {
            send_timeout 1h;
            include uwsgi_params;
            uwsgi_pass upload_server:8080;
        }

        # The uploaded files as a disk. Here they are sent in a single request, of any size
        location /dav {
            client_max_body_size 0;
            uwsgi_request_buffering off;
            # Copying a large folder or saving a large file takes time, before the answer
            uwsgi_read_timeout 1h;
            uwsgi_send_timeout 1h;
            send_timeout 1h;
            include uwsgi_params;
            uwsgi_pass upload_server:8080;
        }

        location = /login {
            limit_req zone=login burst=5 nodelay;
            include uwsgi_params;
            uwsgi_pass upload_server:8080;
        }

    }

}
```

`config/.env`:<br/>

```sh
# Upload folder in the container
UPLOAD_FOLDER=/app/uploads
# Max storage in bytes, this is around 10GB
MAX_STORAGE=10000000000

# Used to sign the sessions: who knows it can log in without password.
# Create your own with: openssl rand -hex 32
FLASK_SECRET_KEY=example_key
# Username
USERNAME=admin
# Password hash (this is "example"). The README explains how to create your own.
# Keep the single quotes, or the parts after the $ would be read as variables
PASSWORD_HASH='scrypt:32768:8:1$NIXNHOPdOy3NcnBY$c353daa678cc508c43b7898a81f12488b372d96391238ad01c6d3e9a8bcc9aed3f2e40022fbdea7f698c18ee5e6aa673952c8a26dea6e67900f7bf6142656a8a'

# The uploaded files can also be opened as a disk with WebDAV, at /dav. "false" disables it
WEBDAV=true

# Default language for the whole server (when multi user will be there then each user will have configurable language)
DEFAULT_LANG=en
```

**Change the secret key and the password before using the server**: the ones above are public. This command asks for a password and prints the `PASSWORD_HASH` line to copy in `config/.env`:

```sh
docker run --rm -it --pull always ghcr.io/luca2040/filepapera:latest python hash_password.py
```

The server doesn't run as root, but as the user with id 1000, which has to be the owner of the uploads folder. On Linux, before starting it:

```sh
mkdir -p uploads
sudo chown -R 1000:1000 uploads
```

The template above lives in `server/config/.env.example`. Copy it to `server/config/.env` before running:

```sh
cp server/config/.env.example server/config/.env
```

### HTTPS

HTTPS is optional, but without it the password and the files can be read by who controls the network. To use it:

1. put the certificate and its key in a `certs` folder next to `compose.yml`, as `fullchain.pem` and `privkey.pem`
2. in `compose.yml`, remove the `#` from the two lines after `For HTTPS`
3. in `config/nginx.conf`, remove the `#` from the four lines after `HTTPS`
4. restart with `docker compose up -d --force-recreate nginx`

HTTP requests are then sent to HTTPS. After renewing the certificate, run `docker compose exec nginx nginx -s reload`.

For a server without a domain, this creates a certificate that is valid for ten years. The browsers show a warning, because nobody guarantees for it. Replace the address with the one of the server:

```sh
mkdir -p certs
openssl req -x509 -newkey rsa:2048 -nodes -days 3650 \
  -subj "/CN=192.168.1.10" -addext "subjectAltName=IP:192.168.1.10" \
  -keyout certs/privkey.pem -out certs/fullchain.pem
```

### WebDAV

The files are also at `/dav`, for example `http://192.168.1.10/dav`, with the same username and password of the site:

- **macOS**: in Finder, Go > Connect to Server
- **Windows**: in Explorer, "Map network drive". Windows accepts it only with HTTPS, and with a certificate that it trusts
- **Linux**: `davs://` (or `dav://` without HTTPS) in the file manager
- many apps for phones and for backups, like rclone, support it too

Finder also saves its own hidden files (`.DS_Store` and `._name`). The site shows them only with the "Show hidden files" button and leaves them out of the downloaded folders, but they use a bit of space. Other WebDAV programs can see them.

### Updating from an older version

If the server doesn't start after an update, the reason is in `docker compose logs upload_server`. Installations older than January 2027 need two changes:

- the old SHA-512 `PASSWORD_HASH` is not accepted anymore: create a new one with the `hash_password.py` command above. The password can stay the same
- the uploaded files belonged to root: change their owner with the `chown` command above

WebDAV and public links also need the current version of `config/nginx.conf`: with an older one, files over 20 MB can't be saved with WebDAV.

---

## Development

### Running with hot reload

From `server/`, the whole `flask` folder is mounted into the container, so any edit to Python, JS, CSS or templates is picked up without rebuilding:

```sh
docker compose up --build
```

To create a password hash, use `docker compose run --rm upload_server python hash_password.py`.

The server is exposed on `localhost:5000`. Python files trigger a Flask reload, while JS/CSS bundles are rebuilt automatically by Flask-Assets (with hash-versioned URLs, so no browser cache busting is needed).

### Tests

Backend (pytest, runs inside the same Docker image as the server):

```sh
# from server/
docker compose run --rm test
```

Frontend (vitest + jsdom):

```sh
# from the repository root
npm install
npm test
```

For a watch loop while editing: `npm run test:watch`.
