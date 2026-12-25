#!/usr/bin/env python3
"""真起一个服务器，从套接字这一侧检查连接处理。用法：断言.py [qi 路径]"""
import base64, http.client, os, signal, socket, subprocess, sys, tempfile, threading, time
from urllib.parse import quote

HERE = os.path.dirname(os.path.abspath(__file__))
QI = sys.argv[1] if len(sys.argv) > 1 else "qi"
with socket.socket() as s:
    s.bind(("127.0.0.1", 0))
    PORT = s.getsockname()[1]
failed = 0


def check(name, ok, detail=""):
    global failed
    failed += not ok
    print(("PASS " if ok else "FAIL ") + name + ("" if ok else f"  {detail!r}"), flush=True)


def connect():
    s = socket.create_connection(("127.0.0.1", PORT), timeout=10)
    s.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
    return s


def get(path, method="GET", body=None, headers={}):
    c = http.client.HTTPConnection("127.0.0.1", PORT, timeout=10)
    c.request(method, quote(path, safe="/?=&"), body, headers)
    r = c.getresponse()
    data = r.read()
    c.close()
    return r.status, data


def read_some(s, want, timeout=5):
    """收到 want 出现为止"""
    s.settimeout(timeout)
    data = b""
    try:
        while want not in data:
            part = s.recv(65536)
            if not part:
                break
            data += part
    except OSError:
        pass
    return data


def closed(s, timeout=5):
    s.settimeout(timeout)
    try:
        while s.recv(65536):
            pass
        return True
    except ConnectionResetError:
        return True
    except OSError:
        return False


def tests(server):
    r = get("/")
    check("普通请求", r == (200, b"ok"), r)

    c = http.client.HTTPConnection("127.0.0.1", PORT, timeout=10)
    got = []
    for _ in range(200):
        c.request("GET", "/")
        got.append(c.getresponse().read())
    check("长连接连发 200 个", got == [b"ok"] * 200)
    c.close()

    one = b"GET / HTTP/1.1\r\nHost: x\r\n\r\n"
    s = connect()
    s.sendall(one * 5)
    data = b""
    while data.count(b"\r\n\r\nok") < 5:
        part = read_some(s, b"\r\n\r\nok")
        if not part:
            break
        data += part
    check("一次发来 5 个请求，按序全部响应", data.count(b"\r\n\r\nok") == 5, data)
    s.close()

    s = connect()
    for piece in (b"GET / HT", b"TP/1.1\r\nHo", b"st: x\r\n\r", b"\n"):
        s.sendall(piece)
        time.sleep(0.03)
    check("请求头拆成几段到达", b"\r\n\r\nok" in read_some(s, b"\r\n\r\nok"))
    s.close()

    body = ("字" * 100000).encode()
    r = get("/echo", "POST", body)
    check("300 KB 的请求主体", r == (200, body), (r[0], len(r[1])))
    s = connect()
    s.sendall(b"POST /echo HTTP/1.1\r\nHost: x\r\nTransfer-Encoding: chunked\r\n\r\n3\r\nabc\r\n")
    time.sleep(0.05)
    s.sendall(b"4\r\ndefg\r\n0\r\n\r\n" + one)
    data = read_some(s, b"\r\n\r\nok")
    check("分块主体，后面紧跟下一个请求", b"abcdefg" in data and data.endswith(b"ok"), data)
    s.close()

    s = connect()
    s.sendall(b"POST /echo HTTP/1.1\r\nHost: x\r\nContent-Length: 99999999\r\n\r\n")
    data = read_some(s, b"\r\n\r\n")
    check("主体超限直接 413 并断开", b" 413 " in data and closed(s), data)

    s = connect()
    s.sendall(one.replace(b"\r\n\r\n", b"\r\nConnection: close\r\n\r\n"))
    data = read_some(s, b"\r\n\r\nok")
    check("Connection: close 之后断开", data.endswith(b"ok") and closed(s), data)

    r = get("/big")
    check("2 MB 的响应", r[0] == 200 and len(r[1]) == 2100000, (r[0], len(r[1])))

    r = get("/用户/小明")
    check("中文路由和中文路径参数", r == (200, "你好 小明".encode()), r)
    r = get("/static/样式.css")
    check("相对路径的静态目录", r == (200, b"body{color:red}"), r)
    r = get("/static/a+b c.txt")
    check("静态文件名里的加号和空格", r == (200, b"plus"), r)
    c = http.client.HTTPConnection("127.0.0.1", PORT, timeout=10)
    c.request("GET", quote("/static/样式.css"))
    first = c.getresponse()
    first.read()
    c.request("GET", quote("/static/样式.css"), headers={"If-None-Match": first.getheader("ETag") or "-"})
    again = c.getresponse()
    check("脚本与样式每次确认，没变回 304", (first.getheader("Cache-Control"), again.status, again.read()) == ("no-cache", 304, b""),
          (first.getheader("Cache-Control"), again.status))
    c.close()
    for path in (b"/static/../%E6%9C%8D%E5%8A%A1.qi", b"/static/%2e%2e/%E6%9C%8D%E5%8A%A1.qi", b"/static/..%2f%E6%9C%8D%E5%8A%A1.qi"):
        s = connect()
        s.sendall(b"GET " + path + b" HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n")
        data = read_some(s, b"\r\n\r\n")
        check("静态目录不能往上跳 " + path.decode()[:16], b" 404 " in data, data)
        s.close()

    r = get("/stream")
    check("流式响应", r == (200, "块0块1块2".encode()), r)

    c = http.client.HTTPConnection("127.0.0.1", PORT, timeout=10)
    seen = []
    for name in ("a", "b", "c"):
        c.request("GET", quote(f"/who?名={name}", safe="/?="))
        seen.append(c.getresponse().read())
    check("任务级数据不跨请求", seen == ["旧=".encode()] * 3, seen)
    c.close()

    s = connect()
    s.sendall(b"GET /boom HTTP/1.1\r\nHost: x\r\n\r\n")
    data = read_some(s, b"\r\n\r\n")
    check("处理函数抛异常：客户端不会一直等", b" 500 " in data or data == b"", data)
    check("处理函数抛异常后服务照常", get("/") == (200, b"ok"))

    key = base64.b64encode(b"0123456789abcdef").decode()
    up = f"GET /ws HTTP/1.1\r\nHost: 127.0.0.1:{PORT}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n".encode()
    frame = lambda t: bytes([0x81, 0x80 | len(t), 0, 0, 0, 0]) + t
    socks = [connect() for _ in range(40)]
    for s in socks:
        s.sendall(up)
    ok = all(b" 101 " in read_some(s, b"\r\n\r\n") for s in socks)
    for i, s in enumerate(socks):
        s.sendall(frame(f"m{i}".encode()))
    ok = ok and all(f"回:m{i}".encode() in read_some(s, f"回:m{i}".encode()) for i, s in enumerate(socks))
    check("40 个 WebSocket 同时在线", ok)
    t = time.time()
    check("WebSocket 占着线程时普通请求照常", get("/") == (200, b"ok") and time.time() - t < 0.5)
    for s in socks:
        s.close()
    s = connect()
    s.sendall(one)
    read_some(s, b"ok")
    s.sendall(up)
    check("长连接上先发普通请求再升级", b" 101 " in read_some(s, b"\r\n\r\n"))
    s.close()
    r = get("/", headers={"Upgrade": "h2c", "Connection": "Upgrade"})
    check("不认识的升级当普通请求", r == (200, b"ok"), r)

    slow, start = [], time.time()
    ts = [threading.Thread(target=lambda: slow.append(get("/slow"))) for _ in range(64)]
    for t in ts:
        t.start()
    time.sleep(0.3)
    worst = 0
    for _ in range(20):
        t = time.time()
        get("/")
        worst = max(worst, time.time() - t)
    for t in ts:
        t.join()
    took = time.time() - start
    check("64 个 1 秒的慢请求并发完成", slow == [(200, b"slow")] * 64 and took < 3, took)
    check("慢请求期间快请求不受影响", worst < 0.4, worst)

    idle = [connect() for _ in range(300)]
    for s in idle:
        s.sendall(one)
    ok = all(b"ok" in read_some(s, b"\r\n\r\nok") for s in idle)
    threads = None
    if os.path.isdir(f"/proc/{server.pid}/task"):
        threads = len(os.listdir(f"/proc/{server.pid}/task"))
    elif sys.platform == "darwin":
        out = subprocess.run(["ps", "-M", "-p", str(server.pid)], capture_output=True, text=True).stdout
        threads = len(out.splitlines()) - 1
    check("300 条空闲连接不占线程", ok and (threads is None or threads < 250), threads)
    for s in idle:
        s.close()

    # 半截请求就断开、连上就断开：不能影响服务
    for _ in range(50):
        s = connect()
        s.sendall(b"POST /echo HTTP/1.1\r\nContent-Length: 10\r\n\r\nabc")
        s.close()
        connect().close()
    check("客户端中途断开后服务照常", get("/") == (200, b"ok"))

    if hasattr(os, "kill") and os.name == "posix":
        fds = lambda: len(os.listdir(f"/proc/{server.pid}/fd")) if os.path.isdir(f"/proc/{server.pid}/fd") else len(
            subprocess.run(["lsof", "-a", "-p", str(server.pid), "-iTCP"], capture_output=True, text=True).stdout.splitlines()
        )
        time.sleep(0.5)
        n = fds()
        check("断开的连接都回收了", n < 40, n)
        server.send_signal(signal.SIGTERM)
        try:
            check("SIGTERM 正常退出", server.wait(5) == 0, server.returncode)
        except subprocess.TimeoutExpired:
            check("SIGTERM 正常退出", False, "5 秒没退")


with tempfile.TemporaryDirectory() as tmp:
    exe = os.path.join(tmp, "server.exe" if os.name == "nt" else "server")
    r = subprocess.run([QI, "compile", "服务.qi", "-o", exe], cwd=HERE, capture_output=True, text=True, encoding="utf-8")
    if r.returncode:
        sys.exit(f"编译失败\n{r.stdout}\n{r.stderr}")
    log = open(os.path.join(tmp, "log"), "w+", encoding="utf-8")
    server = subprocess.Popen([exe], cwd=HERE, env={**os.environ, "QI_TEST_PORT": str(PORT)}, stdout=log, stderr=log)
    try:
        for _ in range(100):
            try:
                connect().close()
                break
            except OSError:
                time.sleep(0.05)
        tests(server)
    finally:
        if server.poll() is None:
            server.kill()
        if failed:
            log.seek(0)
            print(log.read()[-3000:])
        log.close()
sys.exit(1 if failed else 0)
