<h1 align="center">
  <img src="server/flask/app/static/icons/logo.svg" alt="FilePapera" width="460" />
</h1>

<p align="center">
  A file server for one person, to host at home: upload, browse and share your files from any browser.
</p>

![The list of the files, during an upload](docs/files.jpg)

## Features

- **Uploads of any size**: files and whole folders, also by drag and drop. Large files are sent in chunks, and every file is checked when it arrives
- **Sync of folders**: when a dropped folder is already on the server, it can be made the same as the new one. What is not in it anymore is deleted at the end, after showing the list
- **Preview** of images, videos, audio, PDF, markdown and code, with an editor for the text files
- **Public links**, to send a file or a folder to somebody without an account. Each one works for a single download
- **WebDAV**, to open the files as [a disk of the computer](#webdav)
- **Made for mouse, touch and keyboard**: hold a file to select it on a phone, or press `?` to see all the shortcuts
- **Smoke** in the background, that follows the mouse and the files. It turns itself off on slow devices, and there is a button to do it by hand

| | |
| :-: | :-: |
| ![Files dragged over the page](docs/drop.jpg) | ![The window with the uploads](docs/upload.jpg) |
| Drop the files anywhere | Follow every upload |
| ![Preview of a photo](docs/preview.jpg) | ![Preview of a python file](docs/code.jpg) |
| Look at the photos | Read and edit the code |

## Installation

The server is a Docker image, behind nginx. It needs three files:

```
compose.yml
config/
  .env
  nginx.conf
```

**1.** Create `compose.yml`. The files are saved in the `uploads` folder next to it, unless you change its path here:

```yaml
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

**2.** Create `config/.env`, with the settings:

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

**3.** Create `config/nginx.conf`:

<details>
<summary>Show the file</summary>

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

</details>

**4.** On Linux, create the uploads folder. The server doesn't run as root, but as the user with id 1000, which has to be its owner:

```sh
mkdir -p uploads
sudo chown -R 1000:1000 uploads
```

**5.** Start it, then open `http://localhost`, or the address of the server from another device:

```sh
docker compose up -d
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

### Updating

```sh
docker compose pull
docker compose up -d
```

If the server doesn't start after an update, the reason is in `docker compose logs upload_server`. Installations older than January 2027 need two changes:

- the old SHA-512 `PASSWORD_HASH` is not accepted anymore: create a new one with the `hash_password.py` command above. The password can stay the same
- the uploaded files belonged to root: change their owner with the `chown` command above

WebDAV and public links also need the current version of `config/nginx.conf`: with an older one, files over 20 MB can't be saved with WebDAV.

## Development

Create the settings once, then start the server from the `server` folder:

```sh
cp server/config/.env.example server/config/.env
cd server
docker compose up --build
```

It's on `localhost:5000`, with username `admin` and password `example`. To create another password hash, use `docker compose run --rm upload_server python hash_password.py`.

The whole `flask` folder is mounted in the container, so there is no need to rebuild after a change: Python files restart the server, and the JS and CSS bundles are created again when the page is loaded. Only the translations need a restart.

### Tests

The backend tests (pytest) run in the same Docker image as the server, from the `server` folder:

```sh
docker compose run --rm test
```

The frontend ones (vitest and jsdom), from the root of the repository:

```sh
npm install
npm test
```

`npm run test:watch` runs them again after every change.

## License

See [LICENSE.md](LICENSE.md). The font of the site is [Figtree](server/flask/app/static/fonts/figtree-license.txt), with the SIL Open Font License.
