"""Asks for a password and prints the line to put in the .env file"""

import sys
from getpass import getpass
from werkzeug.security import generate_password_hash


def main():
    password = getpass("Password: ")
    if not password:
        sys.exit("The password can't be empty")
    if getpass("Repeat it: ") != password:
        sys.exit("The passwords are different")

    # Without the quotes, Docker Compose reads the parts after the $ as variables
    print(f"\nPASSWORD_HASH='{generate_password_hash(password)}'")


if __name__ == "__main__":
    main()
