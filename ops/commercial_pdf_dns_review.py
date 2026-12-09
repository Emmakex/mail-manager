# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""One bounded DNS snapshot; explicit selection from validated public IPv4s."""
import ipaddress
import json
import re
import socket
import sys
from pathlib import Path

def check_host(host):
    if not re.fullmatch(r"(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}", host):
        raise ValueError("DNS_HOST_REJECTED")

def validate(host, values):
    check_host(host)
    if not isinstance(values, list) or not 1 <= len(values) <= 32 or not all(isinstance(x, str) for x in values):
        raise ValueError("DNS_ADDRESS_COUNT_REJECTED")
    for x in values:
        ip = ipaddress.IPv4Address(x)
        if str(ip) != x or not ip.is_global or ip.is_multicast or ip.is_reserved:
            raise ValueError("DNS_NONPUBLIC_ADDRESS_REJECTED")
    return sorted(set(values))

def choose(host, snapshot, address):
    if not isinstance(snapshot, dict) or set(snapshot) != {"host", "addresses"} or snapshot["host"] != host:
        raise ValueError("DNS_SNAPSHOT_REJECTED")
    values = validate(host, snapshot["addresses"])
    if address not in values:
        raise ValueError("DNS_SELECTED_ADDRESS_NOT_IN_SNAPSHOT")
    return address

def main(args):
    if len(args) == 2 and args[0] == "resolve":
        host = args[1]
        check_host(host)
        values = validate(host, sorted({x[4][0] for x in socket.getaddrinfo(host, 443, socket.AF_INET, socket.SOCK_STREAM)}))
        print(json.dumps({"host": host, "addresses": values}))
    elif len(args) == 4 and args[0] == "select":
        host, address, path = args[1:]
        snapshot = json.loads(Path(path).read_text())
        if not isinstance(snapshot, dict) or set(snapshot) != {"host", "addresses"} or snapshot["host"] != host:
            raise ValueError("DNS_SNAPSHOT_REJECTED")
        values = validate(host, snapshot["addresses"])
        if address == "review":
            with open("/dev/tty", "w", buffering=1) as tty, open("/dev/tty", "r") as answer:
                tty.write("=== DESTINO HTTPS: "+host+" ===\n")
                for value in values:
                    tty.write(value+"\n")
                tty.write("Introduce una de estas IPv4: ")
                tty.flush()
                address = answer.readline().strip()
        print(choose(host, snapshot, address))
    else:
        raise ValueError("DNS_REVIEW_ARGUMENTS_REJECTED")

if __name__ == "__main__":
    try:
        main(sys.argv[1:])
    except (ValueError, OSError, TypeError, KeyError) as exc:
        # Fixed category only; no raw request, credentials or URLs.
        print("COMMERCIAL_DNS_REVIEW_REJECTED", file=sys.stderr)
        sys.exit(1)
