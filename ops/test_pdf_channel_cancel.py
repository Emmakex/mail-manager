# Copyright (c) 2026 Eduardo Yauri. All rights reserved.
"""Synthetic cancellation controls using real Unix sockets and child processes."""
import importlib.util, os, socket, struct, sys, tempfile, threading, time, unittest
from pathlib import Path
spec=importlib.util.spec_from_file_location("channel",Path(__file__).with_name("pdf-channel-cancel-lab.py"))
channel=importlib.util.module_from_spec(spec);spec.loader.exec_module(channel)
class CancelTest(unittest.TestCase):
    def test_full_duplex_frame_and_success(self):
        a,b=socket.socketpair()
        with a,b:
            b.sendall(struct.pack("!I",2)+b"{}")
            raw=channel.read_request(a)
            self.assertEqual(raw,b"{}")
            result=channel.run_child(a,raw,[sys.executable,"-c","import sys; sys.stdin.buffer.read(); print('ok')"],os.getcwd())
            self.assertEqual(result,b"ok\n")
    def test_trailing_or_half_close_denied(self):
        for suffix,half in ((b"x",False),(b"",True)):
            a,b=socket.socketpair()
            with a,b:
                b.sendall(struct.pack("!I",2)+b"{}"+suffix)
                if half:b.shutdown(socket.SHUT_WR)
                with self.assertRaises(ValueError):channel.read_request(a)
    def test_disconnect_kills_and_reaps_running_child(self):
        with tempfile.TemporaryDirectory() as d:
            marker=Path(d)/"pid"
            a,b=socket.socketpair()
            errors=[]
            def run():
                try:channel.run_child(a,b"{}",[sys.executable,"-c","import os,sys,time; sys.stdin.buffer.read(); open(sys.argv[1],'w').write(str(os.getpid())); time.sleep(30)",str(marker)],d)
                except ValueError as e:errors.append(str(e))
            t=threading.Thread(target=run)
            with a,b:
                t.start()
                try:
                    deadline=time.monotonic()+5
                    while time.monotonic()<deadline and (not marker.exists() or not marker.read_text()):time.sleep(.01)
                    self.assertTrue(marker.exists() and marker.read_text())
                    pid=int(marker.read_text())
                    b.close();t.join(3)
                    self.assertFalse(t.is_alive())
                    self.assertTrue(errors and "peer disconnected" in errors[0])
                    with self.assertRaises(ProcessLookupError):os.kill(pid,0)
                finally:b.close();t.join(15)
    def test_output_limit_kills_child(self):
        a,b=socket.socketpair()
        with a,b:
            with self.assertRaisesRegex(ValueError,"output limit"):
                channel.run_child(a,b"{}",[sys.executable,"-c","import sys; sys.stdin.buffer.read(); sys.stdout.write('x'*5000); sys.stdout.flush()"],os.getcwd())
if __name__=="__main__":unittest.main()
