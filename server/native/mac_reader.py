#!/usr/bin/env python3
"""Read-only WeChat 4.1.x database adapter. JSON request on stdin, NDJSON on stdout."""
import json
import base64
import errno
from pathlib import Path
import sys
import time
from collections import OrderedDict

from sqlcipher_probe import DB, load_key
from wechat_db import Reader, literal


_history_cache = OrderedDict()
_last_completion = None
_request_id = None


def source_revision_once(folder, key_file):
    # Metadata only: unchanged requests never reopen SQLite or decrypt history.
    root = Path(folder).resolve(strict=True)
    paths = [Path(key_file).resolve(strict=True)]
    paths += sorted(p for p in root.rglob('*') if p.is_file() and
                    (p.name.endswith('.db') or p.name.endswith('.db-wal')))
    result = []
    for p in paths:
        stat = p.stat()
        result.append((str(p), stat.st_ino, stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns))
    return tuple(result)


def source_revision(folder, key_file):
    # WeChat can replace a WAL while this metadata walk is in progress.
    # macOS occasionally interrupts a directory/stat call; retry the whole walk.
    for attempt in range(3):
        try:
            return source_revision_once(folder, key_file)
        except OSError as error:
            if error.errno != errno.EINTR or attempt == 2:
                raise
            time.sleep(0.1 * (attempt + 1))


def public_error_reason(error):
    if isinstance(error, OSError):
        if error.errno in (errno.EACCES, errno.EPERM):
            return '微信读取已暂停，请允许应用数据访问后重新选择微信数据目录'
        if error.errno == errno.EINTR:
            return '微信本地文件读取暂时中断，请稍后重试'
        return '微信本地文件读取失败，请检查微信连接和访问权限'
    reason = str(error)
    if '/Users/' in reason or '/private/' in reason or '[Errno ' in reason:
        return '微信数据读取失败，请稍后重试'
    return reason[:240] or '微信数据读取失败，请稍后重试'


def handle_request(request):
    global _last_completion
    if request.get('action') != 'history':
        return main(request)
    scope = (request.get('folder'), request.get('keyFile'), request.get('chatId'))
    revision = source_revision(request['folder'], request['keyFile'])
    previous = _history_cache.get(scope)
    if previous and previous[0] == revision and previous[1] == request.get('cursor', {}) and previous[2] == request.get('salts', {}):
        emit({'type': 'done', 'cursor': previous[1], 'salts': previous[2], 'total': 0, 'truncated': False})
        _history_cache.move_to_end(scope)
        return
    _last_completion = None
    main(request)
    done = _last_completion
    try:
        stable = revision == source_revision(request['folder'], request['keyFile'])
    except OSError:
        stable = False  # Completion was already emitted; never emit a second terminal event.
    if done and not done.get('truncated') and stable:
        _history_cache[scope] = (revision, done['cursor'], done['salts'])
        _history_cache.move_to_end(scope)
        while len(_history_cache) > 1000:
            _history_cache.popitem(last=False)


def emit(value):
    global _last_completion
    if value.get('type') == 'done':
        _last_completion = value
    print(json.dumps(dict(value, requestId=_request_id), ensure_ascii=False), flush=True)


def locate_account(folder, key_file):
    folder = Path(folder).resolve(strict=True)
    candidates = [folder, folder / 'db_storage']
    candidates += [p for p in folder.glob('*/db_storage') if p.is_dir()]
    candidates += [p / 'db_storage' for p in folder.iterdir() if p.is_dir() and (p / 'db_storage').is_dir()]
    valid = []
    for root in dict.fromkeys(candidates):
        session = root / 'session/session.db'
        contact = root / 'contact/contact.db'
        if not session.is_file() or not contact.is_file():
            continue
        try:
            with DB(session, load_key(key_file, session)) as db:
                db.query('SELECT count(*) AS n FROM SessionTable')
            with DB(contact, load_key(key_file, contact)) as db:
                db.query('SELECT count(*) AS n FROM contact')
            valid.append(root)
        except (OSError, RuntimeError, ValueError) as error:
            if isinstance(error, OSError) and error.errno in (errno.EACCES, errno.EPERM):
                raise
            continue
    if len(valid) != 1:
        raise RuntimeError('账号数据库与密钥无法唯一匹配；请检查所选目录和密钥')
    return valid[0]


def sessions(root, key_file):
    session = root / 'session/session.db'
    contact = root / 'contact/contact.db'
    with DB(session, load_key(key_file, session)) as db:
        rows = db.query('SELECT username,last_timestamp FROM SessionTable ORDER BY last_timestamp DESC')
    with DB(contact, load_key(key_file, contact)) as db:
        contacts = db.query('SELECT username,remark,nick_name,verify_flag,delete_flag,local_type FROM contact')
        memberships = db.query('SELECT friend.username AS friend_id,room.username AS room_id,'
                               'COALESCE(NULLIF(room_contact.remark,\'\'),'
                               'NULLIF(room_contact.nick_name,\'\'),room.username) AS room_name '
                               'FROM chatroom_member member '
                               'JOIN contact friend ON friend.id=member.member_id '
                               'JOIN chat_room room ON room.id=member.room_id '
                               'LEFT JOIN contact room_contact ON room_contact.username=room.username '
                               'WHERE friend.local_type=1 AND friend.verify_flag=0 '
                               'AND friend.delete_flag=0')
    names = {r['username']: r for r in contacts}
    groups = {}
    for member in memberships:
        friend_id, room_id = member['friend_id'], member['room_id']
        if friend_id and room_id:
            groups.setdefault(friend_id, {})[room_id] = (member['room_name'] or room_id)[:120]
    result = []
    seen = set()
    for row in rows:
        username = row['username'] or ''
        if not username or '@chatroom' in username or username.startswith('gh_'):
            continue
        contact_row = names.get(username)
        if not contact_row and username != 'filehelper':
            continue
        if contact_row and (int(contact_row.get('verify_flag') or 0) != 0 or
                            int(contact_row.get('delete_flag') or 0) != 0):
            continue
        display = (contact_row or {}).get('remark') or (contact_row or {}).get('nick_name') or username
        result.append({'id': username, 'name': display[:120], 'lastAt': int(row['last_timestamp'] or 0),
                       'groups': [{'id': rid, 'name': name} for rid, name in groups.get(username, {}).items()]})
        seen.add(username)
    for username, group_names in groups.items():
        if username in seen or username not in names:
            continue
        contact_row = names[username]
        display = contact_row.get('remark') or contact_row.get('nick_name') or username
        result.append({'id': username, 'name': display[:120], 'lastAt': 0,
                       'groups': [{'id': rid, 'name': name} for rid, name in group_names.items()]})
    return result


def local_avatars(root, key_file, usernames):
    path = root / 'head_image/head_image.db'
    if not path.is_file() or not usernames:
        return {}
    selected = sorted(set(usernames))
    where = ','.join(literal(name) for name in selected)
    with DB(path, load_key(key_file, path)) as db:
        rows = db.query('SELECT username, hex(image_buffer) AS data FROM head_image '
                        f'WHERE username IN ({where}) AND length(image_buffer) BETWEEN 32 AND 100000')
    result = {}
    for row in rows:
        try:
            raw = bytes.fromhex(row['data'])
        except (TypeError, ValueError):
            continue
        if raw.startswith(b'\xff\xd8\xff'):
            mime = 'image/jpeg'
        elif raw.startswith(b'\x89PNG\r\n\x1a\n'):
            mime = 'image/png'
        else:
            continue
        result[row['username']] = f'data:{mime};base64,' + base64.b64encode(raw).decode('ascii')
    return result


def account_id(root, key_file):
    folder = root.parent.name
    candidate = folder.rsplit('_', 1)[0] if len(folder.rsplit('_', 1)[-1]) == 4 else folder
    paths = sorted((root / 'message').glob('message_*.db'))
    for path in paths:
        try:
            with DB(path, load_key(key_file, path)) as db:
                rows = db.query('SELECT rowid FROM Name2Id WHERE user_name=' + literal(candidate))
                if len(rows) == 1:
                    return candidate
        except (OSError, RuntimeError, ValueError) as error:
            if isinstance(error, OSError) and error.errno in (errno.EACCES, errno.EPERM):
                raise
            continue
    raise RuntimeError('无法核对本机账号的发送者身份，已停止读取')


def main(request):
    if request.get('action') not in ('diagnose', 'history'):
        raise RuntimeError('不支持的读取操作')
    key_file = Path(request['keyFile']).resolve(strict=True)
    root = locate_account(request['folder'], key_file)
    self_id = account_id(root, key_file)
    if request['action'] == 'diagnose':
        found = sessions(root, key_file)
        avatars = local_avatars(root, key_file, [s['id'] for s in found if s['lastAt']] + [self_id])
        for session in found:
            session['avatar'] = avatars.get(session['id'])
        emit({'type': 'result', 'accountId': self_id, 'dbRoot': str(root),
              'sessions': found, 'selfAvatar': avatars.get(self_id),
              'capability': 'read_only_history'})
        return
    chat_id = request.get('chatId')
    if not isinstance(chat_id, str) or chat_id not in {s['id'] for s in sessions(root, key_file)}:
        raise RuntimeError('会话不在当前账号的单聊名单内')
    reader = Reader(root, key_file)
    cursor = request.get('cursor') or {}
    if not isinstance(cursor, dict) or any(not isinstance(k, str) or not isinstance(v, int) or v < 0 for k, v in cursor.items()):
        raise RuntimeError('读取检查点无效')
    # Retire the old FTS fallback checkpoint. Only message tables are authoritative.
    cursor = {name: value for name, value in cursor.items() if name != 'message_fts.db'}
    try:
        snapshot = reader.snapshot(chat_id)
    except RuntimeError as error:
        if str(error) == 'conversation_has_no_local_message_table':
            emit({'type': 'done', 'cursor': cursor, 'salts': {}, 'total': 0, 'truncated': False})
            return
        raise
    old_salts = request.get('salts') or {}
    if not isinstance(old_salts, dict):
        raise RuntimeError('数据库校验记录无效')
    for name, salt in old_salts.items():
        if name == 'message_fts.db':
            continue
        if snapshot['salts'].get(name) != salt or snapshot['cursor'].get(name, -1) < cursor.get(name, 0):
            raise RuntimeError('微信数据库已更换或消息序号回退，请重新核对账号')
    # Reconcile a short tail on every pass: message text may be revised,
    # and old FTS imports may have used a stale body for the same local ID.
    cursor = {name: max(0, value - 30) for name, value in cursor.items()}
    total = 0
    while total < 100000:
        rows = reader.read(chat_id, limit=200, after=cursor, self_id=self_id)
        if not rows:
            break
        next_cursor = dict(cursor)
        for row in rows:
            name = row['database']
            next_cursor[name] = max(next_cursor.get(name, 0), int(row['local_id']))
        text_rows = [dict(database=r['database'], localId=int(r['local_id']), timestamp=int(r['create_time']),
                          role='self' if r['from_self'] else 'customer', text=r['text'][:20000])
                     for r in rows if r['text'] is not None and r['from_self'] is not None]
        emit({'type': 'batch', 'cursor': next_cursor, 'salts': snapshot['salts'], 'messages': text_rows,
              'scanned': len(rows), 'omitted': len(rows) - len(text_rows)})
        cursor = next_cursor
        total += len(rows)
    if total >= 100000:
        emit({'type': 'done', 'cursor': cursor, 'salts': snapshot['salts'], 'total': total, 'truncated': True})
        return
    emit({'type': 'done', 'cursor': cursor, 'salts': snapshot['salts'], 'total': total,
          'truncated': total >= 100000})


if __name__ == '__main__':
    for line in sys.stdin:
        try:
            _request_id = None
            request = json.loads(line)
            _request_id = request.get('requestId')
            handle_request(request)
        except Exception as error:
            # Keep the one authorized reader alive for later requests.
            # Do not expose raw DB paths, chat text, SQL, or keys in an error string.
            emit({'type': 'error', 'reason': public_error_reason(error),
                  'code': 'WECHAT_PERMISSION_REQUIRED' if isinstance(error, OSError) and error.errno in (errno.EACCES, errno.EPERM) else None})
