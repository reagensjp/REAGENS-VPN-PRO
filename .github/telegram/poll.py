#!/usr/bin/env python3
"""Telegram-to-GitHub update proposals. Runs under a serialized GitHub Actions job."""
import base64
import json
import os
import sys
import urllib.parse
import urllib.request
import urllib.error

OWNER = 'reagensjp'
REPO = 'REAGENS-VPN-PRO'
USER_ID = 1593021399
MAX_SIZE = 512 * 1024
TARGETS = {'/actualizar_pro': ('pro', 'REAGENS VPN PRO'),
           '/actualizar_5g': ('5g', 'REAGENS VPN PRO 5G ')}
ROOT = '/repos/' + OWNER + '/' + REPO


def call(url, payload=None, headers=None, method=None):
    data = None if payload is None else json.dumps(payload).encode()
    req = urllib.request.Request(url, data=data, method=method,
                                 headers={'Content-Type': 'application/json', **(headers or {})})
    try:
        with urllib.request.urlopen(req, timeout=30) as response:
            if response.status == 204:
                return None
            return json.load(response)
    except urllib.error.HTTPError as error:
        # Never log URLs or response bodies: Telegram URLs contain secrets.
        raise RuntimeError('remote API status %s' % error.code) from None
    except (urllib.error.URLError, TimeoutError):
        raise RuntimeError('remote API unavailable') from None


def telegram(method, payload):
    result = call('https://api.telegram.org/bot' + os.environ['TELEGRAM_TOKEN'] + '/' + method, payload)
    if not result.get('ok'):
        raise RuntimeError('telegram request failed')
    return result.get('result')


def github(path, payload=None, method=None):
    return call('https://api.github.com' + ROOT + path, payload, {
        'Authorization': 'Bearer ' + os.environ['GITHUB_TOKEN'],
        'Accept': 'application/vnd.github+json', 'User-Agent': 'reagens-telegram-updater',
        'X-GitHub-Api-Version': '2022-11-28'}, method)


def command(text):
    parts = (text or '').strip().split()
    if not parts:
        return None
    token = parts[0].lower()
    if '@' in token:
        cmd, bot = token.split('@', 1)
        if bot != 'github2_bot':
            return None
        token = cmd
    return TARGETS.get(token)


def authorized(m):
    return (m.get('from', {}).get('id') == USER_ID and
            m.get('chat', {}).get('id') == USER_ID and
            m.get('chat', {}).get('type') == 'private')


def tell(text):
    telegram('sendMessage', {'chat_id': USER_ID, 'text': text, 'disable_web_page_preview': True})


def pending():
    refs = github('/git/matching-refs/heads/telegram-await-')
    found = []
    for ref in refs:
        name = ref.get('ref', '')
        if name in ('refs/heads/telegram-await-pro', 'refs/heads/telegram-await-5g'):
            found.append(name.removeprefix('refs/heads/'))
    return found


def clear_pending():
    for name in pending():
        github('/git/refs/heads/' + name, method='DELETE')


def set_pending(mode):
    clear_pending()
    sha = github('/git/ref/heads/main')['object']['sha']
    github('/git/refs', {'ref': 'refs/heads/telegram-await-' + mode, 'sha': sha}, 'POST')


def select_pending():
    p = pending()
    if len(p) != 1:
        return None
    return next((v for v in TARGETS.values() if p[0] == 'telegram-await-' + v[0]), None)


def download(document):
    size = document.get('file_size')
    if type(size) is not int or size < 1 or size > MAX_SIZE:
        raise ValueError('size')
    path = telegram('getFile', {'file_id': document['file_id']})['file_path']
    if not isinstance(path, str) or path.startswith('/') or '..' in path.split('/'):
        raise RuntimeError('invalid Telegram file path')
    url = 'https://api.telegram.org/file/bot' + os.environ['TELEGRAM_TOKEN'] + '/' + urllib.parse.quote(path, safe='/')
    try:
        with urllib.request.urlopen(url, timeout=30) as response:
            data = response.read(MAX_SIZE + 1)
    except (urllib.error.URLError, TimeoutError):
        raise RuntimeError('telegram file unavailable') from None
    if len(data) != size or len(data) > MAX_SIZE:
        raise ValueError('size')
    return data


def create_proposal(message, selected):
    mode, path = selected
    data = download(message['document'])
    branch = 'telegram-update-%s-%s' % (mode, message['message_id'])
    prs = github('/pulls?state=all&head=' + urllib.parse.quote(OWNER + ':' + branch))
    if prs:
        pr = prs[0]
        if pr.get('base', {}).get('ref') != 'main':
            raise RuntimeError('invalid existing proposal')
        return pr['html_url']
    refs = github('/git/matching-refs/heads/' + branch)
    exact = [r for r in refs if r.get('ref') == 'refs/heads/' + branch]
    if not exact:
        main_sha = github('/git/ref/heads/main')['object']['sha']
        github('/git/refs', {'ref': 'refs/heads/' + branch, 'sha': main_sha}, 'POST')
    encoded = urllib.parse.quote(path, safe='')
    old = github('/contents/' + encoded + '?ref=' + branch)
    if old.get('path') != path or old.get('type') != 'file':
        raise RuntimeError('target mismatch')
    new_content = base64.b64encode(data).decode('ascii')
    # Retrying after a successful write must not generate a second commit.
    current = old.get('content', '').replace('\n', '')
    if current != new_content:
        github('/contents/' + encoded, {'message': 'Actualizar ' + path.rstrip(),
               'content': new_content, 'sha': old['sha'], 'branch': branch}, 'PUT')
    # No change means GitHub cannot open a PR; report clearly.
    cmp = github('/compare/main...' + branch)
    if cmp.get('ahead_by', 0) == 0:
        return None
    pr = github('/pulls', {'title': 'Actualizar ' + path.rstrip() + ' desde Telegram',
                'head': branch, 'base': 'main',
                'body': 'Propuesta recibida del administrador autorizado. Revisar antes de fusionar.'}, 'POST')
    url = pr.get('html_url', '')
    if not url.startswith('https://github.com/' + OWNER + '/' + REPO + '/pull/'):
        raise RuntimeError('invalid proposal result')
    return url


def process(update):
    message = update.get('message') or {}
    if not authorized(message):
        return
    selected = command(message.get('caption')) if message.get('document') else command(message.get('text'))
    if not message.get('document'):
        if selected:
            set_pending(selected[0])
            tell('Envia ahora el archivo como documento para ' + selected[1].rstrip() + '. Se creara una propuesta para revision; no se cambiara main.')
        else:
            tell('Usa /actualizar_pro o /actualizar_5g y luego envia el archivo como documento. Tambien puedes escribir el comando en el texto del documento.')
        return
    if not selected and not message.get('caption'):
        selected = select_pending()
    if not selected:
        tell('Primero usa /actualizar_pro o /actualizar_5g, o envia el documento con el comando en el texto.')
        return
    try:
        url = create_proposal(message, selected)
    except ValueError:
        tell('El documento debe tener entre 1 byte y 512 KB. No se cambio main.')
        return
    if url:
        tell('Propuesta para ' + selected[1].rstrip() + ': ' + url + '\nMain no fue modificado.')
    else:
        tell('El archivo es igual a la version actual. No se creo una propuesta ni se cambio main.')
    clear_pending()


def main():
    # Acknowledge each update only after its work succeeded; GitHub workflow concurrency
    # must serialize runs. GitHub branch names make proposal creation retryable.
    updates = telegram('getUpdates', {'allowed_updates': ['message'], 'limit': 100, 'timeout': 0})
    for update in updates:
        process(update)
        telegram('getUpdates', {'offset': update['update_id'] + 1, 'limit': 1, 'timeout': 0,
                                'allowed_updates': ['message']})


if __name__ == '__main__':
    try:
        main()
    except Exception as exc:
        print('Execution stopped safely:', type(exc).__name__, file=sys.stderr)
        sys.exit(1)
