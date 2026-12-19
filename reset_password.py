"""Reset one Meeting Hub user's password (also unlocks the account; can turn off 2FA).
Double-click Reset_Admin_Password.bat, or run:   .venv\\Scripts\\python reset_password.py [default-email]
"""
import getpass, os, sys
from pathlib import Path
from dotenv import load_dotenv
from werkzeug.security import generate_password_hash
import mysql.connector
load_dotenv(Path(__file__).resolve().parent/'.env')

def ask_password():
    while True:
        pw=getpass.getpass("New password (minimum 12 characters, nothing shows while typing): ")
        if len(pw)<12: print("  Too short. Use at least 12 characters.\n"); continue
        if getpass.getpass("Type the same password again: ")==pw: return pw
        print("  The two passwords do not match. Try again.\n")

def main(default=""):
    cn=mysql.connector.connect(host=os.getenv('DB_HOST','127.0.0.1'),port=int(os.getenv('DB_PORT','3306')),user=os.getenv('DB_USER','meeting_hub_app'),password=os.getenv('DB_PASSWORD',''),database=os.getenv('DB_NAME','meeting_hub'))
    try:
        cur=cn.cursor()
        cur.execute("SELECT id,username,full_name,role,is_active,totp_enabled FROM users ORDER BY id"); rows=cur.fetchall()
        print("\nMeeting Hub users:")
        for r in rows: print(f"  {r[1]:<40} {r[2][:24]:<25} {r[3]:<7} {'active' if r[4] else 'DISABLED'}")
        while True:
            login=(input(f"\nEmail to reset{f' [{default}]' if default else ''} (q = quit): ").strip() or default).lower()
            if login in ("q",""): print("Nothing changed."); return
            user=next((r for r in rows if r[1].lower()==login),None)
            if user: break
            print("  No user with this email.")
        pw=ask_password()
        off2fa=bool(user[5]) and input("Two-factor login is ON for this user. Turn it off? (y/N): ").strip().lower()=="y"
        cur.execute("UPDATE users SET password_hash=%s,is_active=TRUE"+(",totp_enabled=FALSE,totp_secret=NULL" if off2fa else "")+" WHERE id=%s",(generate_password_hash(pw),user[0]))
        cur.execute("DELETE FROM login_attempts WHERE username IN (%s,%s)",(user[1],user[1].lower()))
        cn.commit(); print(f"\nDONE. Sign in as {user[1]} with the new password.")
    finally: cn.close()

if __name__=="__main__": main(sys.argv[1] if len(sys.argv)>1 else "")
