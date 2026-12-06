# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""Offline full-duplex socket framing and cancellation for a fixed synthetic child."""
import os, select, socket, struct, subprocess, time

LIMIT=16384
OUTPUT_LIMIT=4096
_PEER_EVENTS=select.POLLIN|select.POLLHUP|select.POLLERR|select.POLLNVAL|select.POLLRDHUP

def read_request(conn):
    deadline=time.monotonic()+3
    def exact(n):
        data=bytearray()
        while len(data)<n:
            left=deadline-time.monotonic()
            if left<=0:raise ValueError("frame deadline")
            conn.settimeout(left)
            part=conn.recv(n-len(data))
            if not part:raise ValueError("incomplete")
            data.extend(part)
        return bytes(data)
    n=struct.unpack("!I",exact(4))[0]
    if not 0<n<=LIMIT:raise ValueError("limit")
    data=exact(n)
    # Unlike legacy EOF framing, the peer must stay connected and silent.
    poll=select.poll();poll.register(conn,_PEER_EVENTS)
    if poll.poll(0):raise ValueError("peer closed or trailing data")
    return data

def run_child(conn,raw,argv,cwd,timeout=12,child_env=None):
    if not 0<len(raw)<=LIMIT:raise ValueError("request")
    poll=select.poll();poll.register(conn,_PEER_EVENTS)
    if poll.poll(0):raise ValueError("peer unavailable")
    deadline=time.monotonic()+timeout
    child=subprocess.Popen(argv,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,
        cwd=cwd,env=child_env if child_env is not None else {"PATH":os.environ.get("PATH","/usr/bin:/bin"),"LANG":"C.UTF-8"},close_fds=True)
    try:
        infd=child.stdin.fileno();outfd=child.stdout.fileno()
        os.set_blocking(infd,False);os.set_blocking(outfd,False)
        poll.register(infd,select.POLLOUT|select.POLLERR|select.POLLHUP)
        poll.register(outfd,select.POLLIN|select.POLLERR|select.POLLHUP)
        offset=0;out=bytearray();eof=False
        while True:
            left=deadline-time.monotonic()
            if left<=0:raise ValueError("worker deadline")
            events=dict(poll.poll(max(1,min(50,int(left*1000)))))
            if conn.fileno() in events:raise ValueError("peer disconnected or trailing data")
            if infd in events:
                if events[infd]&(select.POLLERR|select.POLLHUP|select.POLLNVAL):raise ValueError("worker input")
                try:offset+=os.write(infd,raw[offset:])
                except BlockingIOError:pass
                if offset==len(raw):
                    poll.unregister(infd);child.stdin.close()
            if outfd in events:
                try:part=os.read(outfd,OUTPUT_LIMIT+1-len(out))
                except BlockingIOError:part=None
                if part==b"":
                    poll.unregister(outfd);eof=True
                elif part:
                    out.extend(part)
                    if len(out)>OUTPUT_LIMIT:raise ValueError("output limit")
            if eof and child.poll() is not None:
                if child.returncode!=0 or offset!=len(raw) or not out:raise ValueError("worker rejected")
                # Last peer check before releasing a successful result.
                guard=select.poll();guard.register(conn,_PEER_EVENTS)
                if guard.poll(0):raise ValueError("peer unavailable")
                return bytes(out)
    finally:
        if child.poll() is None:child.kill()
        child.wait(timeout=2)
        child.stdin.close();child.stdout.close()
