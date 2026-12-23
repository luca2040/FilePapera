#!/bin/bash

# The debug server is not safe to be exposed, so it has to be asked for explicitly
if [ "$ENV" = "development" ]; then
    echo "Launching in development mode"
    exec python /app/main.py
else
    echo "Launching in production mode"
    exec uwsgi app.ini
fi
