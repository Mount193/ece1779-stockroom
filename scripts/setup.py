"""Generate private credentials once for a fresh checkout, without overwriting them."""
import argparse
import json
from pathlib import Path
import os
import secrets

p=argparse.ArgumentParser()
p.add_argument('--port', type=int, default=8080)
args=p.parse_args()
if not 1 <= args.port <= 65535:
    p.error('port must be 1-65535')
os.umask(0o077)
folder=Path('.local')
folder.mkdir(exist_ok=True)
env=Path('.env')
if env.exists() or (folder/'accounts.json').exists():
    raise SystemExit('Configuration already exists. Reuse .env and .local/accounts.json.')
accounts={name:secrets.token_urlsafe(18) for name in ('owner','manager','staff','north')}
config={'DB_PASSWORD':secrets.token_hex(24),'SESSION_SECRET':secrets.token_hex(32)}
(folder/'db_password').write_text(config['DB_PASSWORD']+'\n')
(folder/'session_secret').write_text(config['SESSION_SECRET']+'\n')
(folder/'accounts.json').write_text(json.dumps(accounts,indent=2)+'\n')
env.write_text('APP_PORT='+str(args.port)+'\nPUBLIC_ORIGIN=http://localhost:'+str(args.port)+'\n'+
               ''.join(k+'='+v+'\n' for k,v in config.items())+
               "DEMO_PASSWORDS='"+json.dumps(accounts,separators=(',',':'))+"'\n")
print('Created .env and .local/accounts.json. Keep both private.')

