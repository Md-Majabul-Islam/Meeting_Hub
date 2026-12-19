import getpass, os
from dotenv import load_dotenv
from werkzeug.security import generate_password_hash
import mysql.connector
load_dotenv()
cn=mysql.connector.connect(host=os.getenv('DB_HOST','127.0.0.1'),port=int(os.getenv('DB_PORT','3306')),user=os.getenv('DB_USER','meeting_hub_app'),password=os.getenv('DB_PASSWORD',''),database=os.getenv('DB_NAME','meeting_hub'))
try:
    email=input('Office email: ').strip().lower(); username=(input('Username [same as email]: ').strip() or email)[:80]; full=input('Full name: ').strip(); role=input('Role (admin/editor/viewer) [admin]: ').strip() or 'admin'
    if role not in ('admin','editor','viewer'): raise SystemExit('Invalid role')
    password=getpass.getpass('Password (minimum 12 characters): ')
    if len(password)<12: raise SystemExit('Password must be at least 12 characters')
    cur=cn.cursor(); cur.execute('INSERT INTO users(username,email,full_name,password_hash,role) VALUES(%s,%s,%s,%s,%s)',(username,email or None,full,generate_password_hash(password),role)); cn.commit(); cur.close(); print('User created successfully.')
finally: cn.close()
