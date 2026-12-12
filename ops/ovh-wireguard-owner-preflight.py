#!/usr/bin/env python3
# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""Phase 18 read-only host inventory. No installation, keys, config writes or SMTP."""
import ipaddress
import json
import pathlib
import re
import shutil
import subprocess
import sys
import os

NET = ipaddress.IPv4Network("10.77.18.0/30")
PORT = 51820
IFACE = "wg-mail-owner"
SITE = pathlib.Path("/srv/kairoseth/edge/sites/mail-mcp.kairoseth.com.caddy")
CFG = pathlib.Path("/opt/mail-manager-owner-dispatch-candidate/config")
STATE = pathlib.Path("/opt/mail-manager-commercial-dispatch-release/state")

def call(*args, optional=False):
    p = subprocess.run(args, capture_output=True, text=True, timeout=15)
    if p.returncode and not optional:
        raise RuntimeError("COMMAND_FAILED:" + args[0])
    return p.stdout if not p.returncode else None

def report(name, value):
    print(name + "=" + str(value), flush=True)

def overlaps(routes):
    for row in routes:
        dst = row.get("dst", "default")
        if dst in ("default", "0.0.0.0/0"):
            continue
        n = ipaddress.ip_network(dst, strict=False)
        if n.version == 4 and n.overlaps(NET):
            return True
    return False

def main():
    if os.geteuid() != 0:
        raise RuntimeError("ROOT_READ_ONLY_REQUIRED")
    if call("hostname", "-s").strip() != "kairoseth-devops-01":
        raise RuntimeError("UNEXPECTED_HOST")
    report("CANDIDATE_SUBNET", NET)
    report("CANDIDATE_UDP_PORT", PORT)
    report("WG_TOOLS", "present" if shutil.which("wg") and shutil.which("wg-quick") else "missing")
    kernel = call("uname", "-r").strip()
    report("KERNEL", kernel)
    cfg = pathlib.Path("/boot/config-" + kernel)
    report("WG_KERNEL_CONFIG", next((x.split("=", 1)[1] for x in cfg.read_text().splitlines() if x.startswith("CONFIG_WIREGUARD=")), "unknown") if cfg.is_file() else "unknown")
    links = json.loads(call("ip", "-j", "link", "show"))
    report("CANDIDATE_INTERFACE_EXISTS", any(x.get("ifname") == IFACE for x in links))
    report("CANDIDATE_CONFIG_EXISTS", os.path.lexists("/etc/wireguard/" + IFACE + ".conf"))
    report("HOST_ROUTE_OVERLAP", overlaps(json.loads(call("ip", "-j", "-4", "route", "show", "table", "all"))))
    # No listing of current peers or private keys.
    ids = call("docker", "network", "ls", "-q").split()
    conflict = False
    if ids:
        for network in json.loads(call("docker", "network", "inspect", *ids)):
            for item in network.get("IPAM", {}).get("Config", []) or []:
                if item.get("Subnet"):
                    n = ipaddress.ip_network(item["Subnet"], strict=False)
                    conflict |= n.version == 4 and n.overlaps(NET)
    report("DOCKER_NETWORK_OVERLAP", conflict)
    report("UDP_PORT_IN_USE", bool(call("ss", "-H", "-lun", "sport = :" + str(PORT)).strip()))
    for cmd in ("nft", "iptables", "ip6tables", "ufw"):
        report("TOOL_" + cmd.upper(), bool(shutil.which(cmd)))
    report("UFW_ACTIVE", call("systemctl", "is-active", "ufw.service", optional=True) is not None)
    report("NFTABLES_ACTIVE", call("systemctl", "is-active", "nftables.service", optional=True) is not None)
    report("IP_FORWARD", call("sysctl", "-n", "net.ipv4.ip_forward").strip())
    ports = json.loads(call("docker", "inspect", "--format", "{{json .NetworkSettings.Ports}}", "kairoseth-edge-caddy"))
    report("CADDY_HTTPS_PUBLISHED", bool(ports.get("443/tcp")))
    report("COMMERCIAL_ACTIVE", STATE.read_text().strip() == "ACTIVE")
    files = [SITE, CFG / "approval.caddy", CFG / "dispatch.caddy"]
    if any(not f.is_file() or f.is_symlink() for f in files):
        raise RuntimeError("CONFIG_FILE_SHAPE_CHANGED")
    texts = [f.read_text() for f in files]
    report("DISPATCH_FILE_PARITY", texts[0] == texts[2])
    ips = [re.findall(r"(?m)^[ \t]*remote_ip ([0-9.]+)/32$", x) for x in texts]
    report("EXACT_PUBLIC_IP_PROFILE", all(len(x) == 2 and x[0] == x[1] and ipaddress.IPv4Address(x[0]).is_global for x in ips) and ips[0] == ips[1] == ips[2])
    for unit in ("mail-owner-web.service", "mail-owner-draft.socket", "mail-owner-caddy-bridge.socket", "mail-owner-dispatch.socket", "mail-manager-oauth-gateway.service"):
        report(unit, call("systemctl", "is-active", unit, optional=True) is not None)
    print("PREFLIGHT_COMPLETE")
    print("NO_CONFIGURATION_CHANGED")
    print("NO_EMAIL_SENT")

if __name__ == "__main__":
    try:
        main()
    except Exception as e:
        print("PREFLIGHT_STOPPED:" + type(e).__name__)
        sys.exit(1)
