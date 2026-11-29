"""Isolated encrypted snapshots: SQLite never opens the live WeChat files.

SQLITE_OPEN_READONLY still permits SQLite to rebuild/write the source WAL index.
Only ordinary read-only file descriptors touch the source here. A private copy
is published after DB/WAL metadata stays unchanged across the entire capture.
"""
from collections import OrderedDict
from pathlib import Path
import os
import shutil
import struct
import tempfile
import time

from disk_inventory import checksum

_CACHE = OrderedDict()
_MAX_SNAPSHOTS = 8


def signature(path):
    try:
        s = path.stat()
        return (s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns, s.st_ctime_ns)
    except FileNotFoundError:
        return None


def committed_wal(data):
    """Return only a checksum-verified committed prefix; never repair checksums."""
    if not data:
        return b''
    if len(data) < 32:
        raise RuntimeError('微信日志正在写入，请稍后重试')
    magic, version, size, _, a, b, c0, c1 = struct.unpack('>8I', data[:32])
    if magic not in (0x377f0682, 0x377f0683) or version != 3007000 or not 512 <= size <= 65536 or size & (size-1):
        raise RuntimeError('微信日志格式不受支持，已停止同步')
    order = '<' if magic == 0x377f0682 else '>'
    state = checksum(data[:24], (0, 0), order)
    if state != (c0, c1):
        raise RuntimeError('微信日志校验失败，已停止同步')
    stride = size + 24
    end = 0
    invalid = False
    for offset in range(32, len(data)-stride+1, stride):
        frame = data[offset:offset+stride]
        page, commit, fa, fb, fc0, fc1 = struct.unpack('>6I', frame[:24])
        if (fa, fb) != (a, b):
            break  # Checkpoint reset: the preallocated tail belongs to an old WAL.
        candidate = checksum(frame[24:], checksum(frame[:8], state, order), order)
        invalid = invalid or not page or candidate != (fc0, fc1)
        if commit:
            if invalid:
                raise RuntimeError('微信事务日志校验异常，无法确认最新消息；请重启微信后重试')
            end = offset + stride
        state = candidate
    return data[:end]


def snapshot(path):
    source = Path(path).resolve(strict=True)
    wal = Path(str(source) + '-wal')
    for attempt in range(3):
        before = (signature(source), signature(wal))
        cached = _CACHE.get(source)
        if cached and cached[0] == before:
            _CACHE.move_to_end(source)
            return cached[2]
        temp = tempfile.TemporaryDirectory(prefix='weiyan-encrypted-')
        target = Path(temp.name) / source.name
        try:
            # Open destination privately before copying. No decrypted pages on disk.
            fd = os.open(target, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
            with os.fdopen(fd, 'wb') as dest, source.open('rb') as src:
                shutil.copyfileobj(src, dest)
            data = wal.read_bytes() if before[1] else b''
            if before != (signature(source), signature(wal)):
                temp.cleanup()
                time.sleep(0.02)
                continue
            prefix = committed_wal(data)
            if prefix:
                fd = os.open(str(target)+'-wal', os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
                with os.fdopen(fd, 'wb') as dest:
                    dest.write(prefix)
            previous = _CACHE.pop(source, None)
            if previous:
                previous[1].cleanup()
            _CACHE[source] = (before, temp, target)
            while len(_CACHE) > _MAX_SNAPSHOTS:
                _CACHE.popitem(last=False)[1][1].cleanup()
            return target
        except BaseException:
            temp.cleanup()
            raise
    raise RuntimeError('微信数据持续写入中，将在下一轮自动重试')
