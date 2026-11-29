import hashlib
import errno
import os
from pathlib import Path
import struct
import sys
import tempfile
import unittest
from unittest.mock import patch
import io
from contextlib import redirect_stdout

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'server/native'))
from sqlcipher_probe import DB
from readonly_snapshot import committed_wal, snapshot
from disk_inventory import checksum


class SnapshotTests(unittest.TestCase):
    def test_live_incoming_outgoing_without_source_mutation(self):
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp) / 'chat.db'
            key = os.urandom(32).hex()
            with DB(source, key, fixture_write=True) as writer:
                writer.query('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; '
                             'CREATE TABLE messages(id INTEGER PRIMARY KEY, role TEXT, text TEXT); '
                             'PRAGMA wal_checkpoint(TRUNCATE);')
                writer.query("INSERT INTO messages VALUES(1,'customer','receive-A');")
                def fingerprints():
                    return {p.name: hashlib.sha256(p.read_bytes()).hexdigest()
                            for p in Path(tmp).glob('chat.db*')}
                before = fingerprints()
                with DB(source, key) as reader:
                    self.assertEqual(reader.query('SELECT * FROM messages')[0]['text'], 'receive-A')
                self.assertEqual(before, fingerprints())
                writer.query("INSERT INTO messages VALUES(2,'self','send-B');")
                before = fingerprints()
                with DB(source, key) as reader:
                    self.assertEqual([r['role'] for r in reader.query('SELECT * FROM messages ORDER BY id')],
                                     ['customer', 'self'])
                self.assertEqual(before, fingerprints())
                writer.query("BEGIN; INSERT INTO messages VALUES(3,'customer','uncommitted');")
                with DB(source, key) as reader:
                    self.assertEqual(reader.query('SELECT count(*) n FROM messages')[0]['n'], '2')
                writer.query('ROLLBACK;')
                self.assertEqual(snapshot(source).stat().st_mode & 0o077, 0)

    def test_bad_committed_wal_is_reported_instead_of_stale_success(self):
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp) / 'chat.db'
            with DB(source, os.urandom(32).hex(), fixture_write=True) as writer:
                writer.query('PRAGMA journal_mode=WAL; CREATE TABLE t(id); INSERT INTO t VALUES(1);')
                data = bytearray(Path(str(source)+'-wal').read_bytes())
                self.assertTrue(committed_wal(data))
                data[60] ^= 1
                with self.assertRaisesRegex(RuntimeError, '事务日志校验异常'):
                    committed_wal(data)

    def test_checkpoint_preallocated_tail_is_not_a_new_commit(self):
        # Header for generation 2 followed by a frame from generation 1.
        header = struct.pack('>6I', 0x377f0682, 3007000, 4096, 1, 123, 456)
        header += struct.pack('>2I', *checksum(header, (0, 0), '<'))
        frame = struct.pack('>6I', 1, 1, 122, 455, 0, 0) + bytes(4096)
        self.assertEqual(committed_wal(header + frame), b'')

    def test_unchanged_history_fast_path_invalidates_on_source_change(self):
        import mac_reader
        mac_reader._history_cache.clear()
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp) / 'message_0.db'
            source.write_bytes(b'one')
            key = Path(tmp) / 'keys.json'
            key.write_text('{}')
            request = dict(action='history', folder=tmp, keyFile=str(key), chatId='test',
                           cursor={'message_0.db': 1}, salts={'message_0.db': 'salt'})
            def read(req):
                mac_reader.emit(dict(type='done', cursor=req['cursor'], salts=req['salts'],
                                     total=0, truncated=False))
            with patch.object(mac_reader, 'main', side_effect=read) as work, redirect_stdout(io.StringIO()):
                mac_reader.handle_request(request)
                mac_reader.handle_request(request)
                self.assertEqual(work.call_count, 1)
                source.write_bytes(b'new commit')
                mac_reader.handle_request(request)
                self.assertEqual(work.call_count, 2)
                wal = Path(str(source) + '-wal')
                wal.write_bytes(b'new WAL commit')
                mac_reader.handle_request(request)
                self.assertEqual(work.call_count, 3)
                mac_reader.handle_request({**request, 'cursor': {'message_0.db': 0}})
                self.assertEqual(work.call_count, 4)

    def test_file_race_after_done_does_not_emit_a_second_terminal_event(self):
        import mac_reader
        mac_reader._history_cache.clear()
        request = dict(action='history', folder='test', keyFile='test', chatId='a', cursor={}, salts={})
        def read(req):
            mac_reader.emit(dict(type='done', cursor={}, salts={}, total=0, truncated=False))
        output = io.StringIO()
        with patch.object(mac_reader, 'source_revision', side_effect=[('before',), FileNotFoundError()]), \
             patch.object(mac_reader, 'main', side_effect=read), redirect_stdout(output):
            mac_reader.handle_request(request)
        self.assertEqual(len(output.getvalue().splitlines()), 1)

    def test_interrupted_metadata_read_retries_without_exposing_local_path(self):
        import mac_reader
        interrupted = InterruptedError(errno.EINTR, 'Interrupted system call', '/private/example.db')
        with patch.object(mac_reader, 'source_revision_once', side_effect=[interrupted, ('stable',)]) as read, \
             patch.object(mac_reader.time, 'sleep') as pause:
            self.assertEqual(mac_reader.source_revision('folder', 'key'), ('stable',))
        self.assertEqual(read.call_count, 2)
        pause.assert_called_once()
        with patch.object(mac_reader, 'source_revision_once', side_effect=interrupted), \
             patch.object(mac_reader.time, 'sleep') as pause:
            with self.assertRaises(InterruptedError):
                mac_reader.source_revision('folder', 'key')
        self.assertEqual(pause.call_count, 2)
        self.assertNotIn('/private/', mac_reader.public_error_reason(interrupted))
        self.assertNotIn('Errno', mac_reader.public_error_reason(interrupted))


unittest.main()
