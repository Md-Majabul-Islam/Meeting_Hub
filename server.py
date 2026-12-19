import os
import re
import subprocess
import json
import secrets
from pathlib import Path
from functools import wraps
from datetime import timedelta, datetime, timezone
from flask import Flask, jsonify, request, send_from_directory, session
from werkzeug.middleware.proxy_fix import ProxyFix
from urllib.parse import urlparse
from werkzeug.security import generate_password_hash, check_password_hash
import mysql.connector
from mysql.connector import Error
from dotenv import load_dotenv
import pyotp
from cryptography.fernet import Fernet, InvalidToken

load_dotenv()
BASE_DIR = Path(__file__).resolve().parent
app = Flask(__name__, static_folder=None)
app.wsgi_app = ProxyFix(app.wsgi_app, x_for=1, x_proto=1, x_host=1)
app.secret_key = os.getenv("FLASK_SECRET_KEY") or secrets.token_hex(32)
app.config.update(
    SESSION_COOKIE_NAME="meeting_hub_session",  # cookies ignore the port, so keep it unique on this PC
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SECURE=os.getenv("SESSION_COOKIE_SECURE", "false").lower() == "true",
    SESSION_COOKIE_SAMESITE="Lax",
    PERMANENT_SESSION_LIFETIME=timedelta(hours=int(os.getenv("SESSION_HOURS", "8"))),
)

TWOFA_KEY = os.getenv("MOM_2FA_ENCRYPTION_KEY", "")
fernet = Fernet(TWOFA_KEY.encode()) if TWOFA_KEY else None
LOGIN_MAX_ATTEMPTS = int(os.getenv("LOGIN_MAX_ATTEMPTS", "5"))
LOGIN_LOCK_MINUTES = int(os.getenv("LOGIN_LOCK_MINUTES", "15"))

DB_CONFIG = {
    "host": os.getenv("DB_HOST", "127.0.0.1"), "port": int(os.getenv("DB_PORT", "3306")),
    "user": os.getenv("DB_USER", "meeting_hub_app"), "password": os.getenv("DB_PASSWORD", ""),
    "database": os.getenv("DB_NAME", "meeting_hub"), "charset": "utf8mb4", "use_unicode": True,
}


@app.after_request
def security_headers(response):
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    response.headers.setdefault("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
    return response

@app.before_request
def enforce_same_origin():
    if request.method in ("POST", "PUT", "PATCH", "DELETE") and request.path.startswith("/api/"):
        origin = request.headers.get("Origin")
        if not origin or urlparse(origin).netloc.lower() != request.host.lower():
            return jsonify({"error": "Request origin could not be verified."}), 403


def connect():
    return mysql.connector.connect(**DB_CONFIG)


def audit_event(event_type, entity_type=None, entity_id=None, details=None, user=None):
    """Append-only activity trail for authentication and business actions."""
    user = user or current_user() or {}
    conn = connect()
    try:
        cur = conn.cursor()
        cur.execute("INSERT INTO audit_logs(user_id,username,event_type,entity_type,entity_id,details,ip_address,user_agent) VALUES(%s,%s,%s,%s,%s,%s,%s,%s)",
            (user.get("id"), user.get("username"), event_type, entity_type, str(entity_id) if entity_id is not None else None,
             json.dumps(details or {}, ensure_ascii=False), request.headers.get("X-Forwarded-For", request.remote_addr)[:64], request.headers.get("User-Agent", "")[:500]))
        conn.commit(); cur.close()
    finally: conn.close()

def get_lock_state(username, ip):
    conn=connect()
    try:
        cur=conn.cursor(); cur.execute("SELECT failed_count,locked_until FROM login_attempts WHERE username=%s AND ip_address=%s",(username,ip)); row=cur.fetchone(); cur.close()
        if row and row[1] and row[1] > datetime.now(): return row
        return row
    finally: conn.close()

def record_login_failure(username, ip):
    conn=connect()
    try:
        cur=conn.cursor(); cur.execute("INSERT INTO login_attempts(username,ip_address,failed_count) VALUES(%s,%s,1) ON DUPLICATE KEY UPDATE failed_count=failed_count+1",(username,ip))
        cur.execute("SELECT failed_count FROM login_attempts WHERE username=%s AND ip_address=%s",(username,ip)); count=cur.fetchone()[0]
        if count >= LOGIN_MAX_ATTEMPTS:
            cur.execute("UPDATE login_attempts SET locked_until=%s WHERE username=%s AND ip_address=%s",(datetime.now()+timedelta(minutes=LOGIN_LOCK_MINUTES),username,ip))
        conn.commit(); cur.close()
    finally: conn.close()

def clear_login_failures(username, ip):
    conn=connect()
    try:
        cur=conn.cursor(); cur.execute("DELETE FROM login_attempts WHERE username=%s AND ip_address=%s",(username,ip)); conn.commit(); cur.close()
    finally: conn.close()

def encrypt_totp_secret(secret):
    if not fernet: raise RuntimeError("Set MOM_2FA_ENCRYPTION_KEY in .env before enabling 2FA.")
    return fernet.encrypt(secret.encode()).decode()

def decrypt_totp_secret(value):
    if not fernet: raise RuntimeError("MOM_2FA_ENCRYPTION_KEY is not configured.")
    return fernet.decrypt(value.encode()).decode()

def initialize_database():
    conn = connect()
    try:
        cur = conn.cursor()
        cur.execute("""CREATE TABLE IF NOT EXISTS meetings (
            id VARCHAR(80) PRIMARY KEY, name VARCHAR(500) NOT NULL, reference_no VARCHAR(150) NULL,
            meeting_date DATE NOT NULL, start_time VARCHAR(10) NULL, end_time VARCHAR(10) NULL,
            facilitator VARCHAR(255) NULL, venue VARCHAR(255) NULL, remarks TEXT NULL,
            present_json JSON NOT NULL, absent_json JSON NOT NULL, recorded_by VARCHAR(255) NULL,
            designation VARCHAR(255) NULL, email VARCHAR(255) NULL, actions_json JSON NOT NULL,
            record_state ENUM('draft','final') NOT NULL DEFAULT 'final', owner_user_id BIGINT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            INDEX idx_meeting_date (meeting_date), INDEX idx_meeting_reference (reference_no)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci""")
        # Draft/final support for databases created before this feature (existing MOMs become 'final').
        for column, definition in (("record_state", "ENUM('draft','final') NOT NULL DEFAULT 'final'"), ("owner_user_id", "BIGINT NULL")):
            cur.execute("SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=%s AND TABLE_NAME='meetings' AND COLUMN_NAME=%s", (DB_CONFIG["database"], column))
            if cur.fetchone()[0] == 0:
                try: cur.execute(f"ALTER TABLE meetings ADD COLUMN {column} {definition}")
                except Error as exc:
                    raise SystemExit(f"Cannot add meetings.{column}: {exc}\nRun migrate_draft_lock.sql once as a MySQL admin (root), then start the portal again.")
        cur.execute("""CREATE TABLE IF NOT EXISTS users (
            id BIGINT AUTO_INCREMENT PRIMARY KEY, username VARCHAR(80) NOT NULL UNIQUE,
            email VARCHAR(255) NULL UNIQUE,
            full_name VARCHAR(160) NOT NULL, password_hash VARCHAR(255) NOT NULL,
            role ENUM('admin','editor','viewer') NOT NULL DEFAULT 'viewer',
            is_active BOOLEAN NOT NULL DEFAULT TRUE,
            totp_secret TEXT NULL, totp_enabled BOOLEAN NOT NULL DEFAULT FALSE,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci""")
        for column, definition in (("totp_secret", "TEXT NULL"), ("totp_enabled", "BOOLEAN NOT NULL DEFAULT FALSE")):
            cur.execute("SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=%s AND TABLE_NAME='users' AND COLUMN_NAME=%s", (DB_CONFIG["database"], column))
            if cur.fetchone()[0] == 0:
                cur.execute(f"ALTER TABLE users ADD COLUMN {column} {definition}")
        # Email login: employees sign in with their office email (username still works for existing accounts).
        cur.execute("SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA=%s AND TABLE_NAME='users' AND COLUMN_NAME='email'", (DB_CONFIG["database"],))
        if cur.fetchone()[0] == 0:
            try: cur.execute("ALTER TABLE users ADD COLUMN email VARCHAR(255) NULL UNIQUE AFTER username")
            except Error as exc:
                raise SystemExit(f"Cannot add users.email: {exc}\nRun migrate_email_login.sql once as a MySQL admin (root), then start the portal again.")
        cur.execute("""CREATE TABLE IF NOT EXISTS login_attempts (
            username VARCHAR(80) NOT NULL, ip_address VARCHAR(64) NOT NULL,
            failed_count INT NOT NULL DEFAULT 0, locked_until DATETIME NULL,
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            PRIMARY KEY(username, ip_address)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4""")
        cur.execute("""CREATE TABLE IF NOT EXISTS audit_logs (
            id BIGINT AUTO_INCREMENT PRIMARY KEY, user_id BIGINT NULL, username VARCHAR(80) NULL,
            event_type VARCHAR(80) NOT NULL, entity_type VARCHAR(80) NULL, entity_id VARCHAR(100) NULL,
            details JSON NULL, ip_address VARCHAR(64) NULL, user_agent VARCHAR(500) NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            INDEX idx_audit_created (created_at), INDEX idx_audit_user (username)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4""")
        # Self sign-ups wait here until an admin approves them; only then does a row in users exist.
        cur.execute("""CREATE TABLE IF NOT EXISTS signup_requests (
            id BIGINT AUTO_INCREMENT PRIMARY KEY, email VARCHAR(80) NOT NULL UNIQUE,
            full_name VARCHAR(160) NOT NULL, password_hash VARCHAR(255) NOT NULL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci""")
        conn.commit(); cur.close()
    finally: conn.close()


EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")

def normalize_email(value):
    value = str(value or "").strip().lower()
    return value if value and EMAIL_RE.match(value) and len(value) <= 255 else None


def password_in_use(cur, password, exclude_user_id=None):
    # Admin-set passwords must be unique per employee. Only a handful of users, so checking each hash is cheap.
    cur.execute("SELECT id,password_hash FROM users")
    return any(uid!=exclude_user_id and check_password_hash(h,password) for uid,h in cur.fetchall())


def current_user():
    if not session.get("user_id"):
        return None
    return {"id": session["user_id"], "username": session["username"],
            "fullName": session["full_name"], "role": session["role"]}


def login_required(fn):
    @wraps(fn)
    def wrapper(*args, **kwargs):
        if not current_user(): return jsonify({"error": "Authentication required."}), 401
        return fn(*args, **kwargs)
    return wrapper


def roles_required(*roles):
    def deco(fn):
        @wraps(fn)
        @login_required
        def wrapper(*args, **kwargs):
            if session.get("role") not in roles:
                return jsonify({"error": "You do not have permission to perform this action."}), 403
            return fn(*args, **kwargs)
        return wrapper
    return deco


MEETING_COLS = ("id,name,reference_no,meeting_date,start_time,end_time,facilitator,venue,remarks,"
                "present_json,absent_json,recorded_by,designation,email,actions_json,record_state,owner_user_id")


def can_see_action(action, user_id, owner_id):
    """An action row with restrictedTo is visible only to those users and to the MOM's creator."""
    if owner_id and owner_id == user_id: return True
    allowed = action.get("restrictedTo")
    return not allowed or user_id in allowed


def visible_actions(actions, user_id, owner_id):
    return [a for a in actions if can_see_action(a, user_id, owner_id)]


def clean_id_list(raw):
    ids = []
    for x in (raw if isinstance(raw, list) else []):
        try: ids.append(int(x))
        except (TypeError, ValueError): pass
    return sorted(set(ids))[:100]


def sanitize_restrictions(cur, m, keep_acks=False):
    """Validate each row's 'who can see it' and 'assigned to' lists. A row that asked for a restriction can never
    silently become public, and acknowledgements can only be written by the acknowledge endpoint."""
    wanted = set()
    for a in m.get("actions") or []:
        if not isinstance(a, dict): raise ValueError("Invalid action row.")
        for derived in ("restrictedNames", "assignees"): a.pop(derived, None)      # derived on read, never stored
        raw = a.get("restrictedTo")
        if not raw: a.pop("restrictedTo", None)
        else:
            ids = clean_id_list(raw)
            if not ids: raise ValueError("Invalid 'who can see this row' selection.")
            a["restrictedTo"] = ids; wanted.update(ids)
        raw = a.get("assigneeIds")
        if not raw: a.pop("assigneeIds", None)
        else:
            ids = clean_id_list(raw)
            if not ids: raise ValueError("Invalid assignee selection.")
            a["assigneeIds"] = ids; wanted.update(ids)
        if a.get("restrictedTo") and a.get("assigneeIds") and set(a["assigneeIds"]) - set(a["restrictedTo"]):
            raise ValueError("Everyone assigned to a restricted row must also be allowed to see it.")
        if keep_acks and isinstance(a.get("acks"), list):
            ok = set(a.get("assigneeIds") or [])
            a["acks"] = [k for k in a["acks"] if isinstance(k, dict) and isinstance(k.get("userId"), int) and isinstance(k.get("at"), str) and k["userId"] in ok]
        else: a.pop("acks", None)
    if wanted:
        cur.execute("SELECT id FROM users WHERE id IN (%s)" % ",".join(["%s"] * len(wanted)), tuple(wanted))
        if wanted - {r[0] for r in cur.fetchall()}: raise ValueError("Some selected users no longer exist.")


def attach_restricted_names(cur, meetings):
    ids = set()
    for m in meetings:
        for a in m["actions"]:
            ids.update(a.get("restrictedTo") or []); ids.update(a.get("assigneeIds") or [])
    if not ids: return
    cur.execute("SELECT id,full_name FROM users WHERE id IN (%s)" % ",".join(["%s"] * len(ids)), tuple(ids))
    names = dict(cur.fetchall())
    for m in meetings:
        for a in m["actions"]:
            if a.get("restrictedTo"): a["restrictedNames"] = [names.get(i, "Unknown user") for i in a["restrictedTo"]]
            if a.get("assigneeIds"):
                acked = {k.get("userId"): k.get("at") for k in (a.get("acks") or [])}
                a["assignees"] = [{"id": i, "name": names.get(i, "Unknown user"), "ackAt": acked.get(i)} for i in a["assigneeIds"]]


def serialize_row(row):
    me = session.get("user_id")
    return {"id": row[0], "name": row[1], "reference": row[2], "date": row[3].isoformat() if row[3] else "",
        "startTime": row[4] or "", "endTime": row[5] or "", "facilitator": row[6] or "", "venue": row[7] or "",
        "remarks": row[8] or "", "present": row[9] if isinstance(row[9], list) else json.loads(row[9] or "[]"),
        "absent": row[10] if isinstance(row[10], list) else json.loads(row[10] or "[]"), "recordedBy": row[11] or "",
        "designation": row[12] or "", "email": row[13] or "",
        "actions": visible_actions(row[14] if isinstance(row[14], list) else json.loads(row[14] or "[]"), me, row[16]),
        "state": row[15] or "final", "isMine": bool(me and row[16] == me)}


def validate_meeting(data):
    if not isinstance(data, dict): raise ValueError("Meeting data must be a JSON object.")
    if not str(data.get("id", "")).strip(): raise ValueError("Meeting ID is required.")
    if not str(data.get("name", "")).strip(): raise ValueError("Meeting name is required.")
    if not str(data.get("date", "")).strip(): raise ValueError("Meeting date is required.")
    if not isinstance(data.get("actions", []), list): raise ValueError("Actions must be a list.")
    return data


def normalize_meeting(m, state):
    """Final MOMs need the full required fields; drafts only need an ID (name/date get placeholders)."""
    if state == "final": return validate_meeting(m)
    if not isinstance(m, dict): raise ValueError("Meeting data must be a JSON object.")
    if not str(m.get("id", "")).strip(): raise ValueError("Meeting ID is required.")
    if not isinstance(m.get("actions", []), list): raise ValueError("Actions must be a list.")
    m["name"] = str(m.get("name") or "").strip() or "Untitled draft"
    m["date"] = str(m.get("date") or "").strip() or datetime.now().date().isoformat()
    return m


def meeting_values(m):
    return (m["name"].strip(), m.get("reference") or None, m["date"], m.get("startTime") or None, m.get("endTime") or None,
        m.get("facilitator") or None, m.get("venue") or None, m.get("remarks") or None,
        json.dumps(m.get("present") or [], ensure_ascii=False), json.dumps(m.get("absent") or [], ensure_ascii=False),
        m.get("recordedBy") or None, m.get("designation") or None, m.get("email") or None,
        json.dumps(m.get("actions") or [], ensure_ascii=False))


def insert_meeting(cur, m, state, owner_id):
    cur.execute("""INSERT INTO meetings (name,reference_no,meeting_date,start_time,end_time,facilitator,venue,remarks,
        present_json,absent_json,recorded_by,designation,email,actions_json,id,record_state,owner_user_id)
        VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
        (*meeting_values(m), m["id"], state, owner_id))


def update_draft_row(cur, m, state):
    """The record_state='draft' guard makes the lock atomic: a final MOM can never be overwritten."""
    cur.execute("""UPDATE meetings SET name=%s,reference_no=%s,meeting_date=%s,start_time=%s,end_time=%s,facilitator=%s,venue=%s,
        remarks=%s,present_json=%s,absent_json=%s,recorded_by=%s,designation=%s,email=%s,actions_json=%s,record_state=%s
        WHERE id=%s AND record_state='draft'""", (*meeting_values(m), state, m["id"]))
    return cur.rowcount


def lock_meeting_row(cur, meeting_id):
    cur.execute("SELECT record_state,owner_user_id FROM meetings WHERE id=%s FOR UPDATE", (meeting_id,))
    return cur.fetchone()


@app.get("/api/health")
def health():
    try:
        c=connect(); c.close(); return jsonify({"ok":True,"database":DB_CONFIG["database"]})
    except Error: return jsonify({"ok":False,"error":"Database unavailable."}),503

SIGNUP_MAX_PER_IP_HOUR = 5
SIGNUP_MAX_PER_HOUR = 50

def signup_is_pending(conn, email, password):
    # Only someone who knows the password they signed up with is told that the request is still waiting.
    cur=conn.cursor(); cur.execute("SELECT password_hash FROM signup_requests WHERE email=%s",(email,)); row=cur.fetchone(); cur.close()
    return bool(row and check_password_hash(row[0],password))

@app.post("/api/signup")
def signup():
    d=request.get_json(silent=True) or {}; email=normalize_email(d.get("email")); full=str(d.get("fullName","")).strip(); password=str(d.get("password",""))
    if not full or len(full)>160: return jsonify({"error":"Enter your full name."}),400
    if not email or len(email)>80: return jsonify({"error":"Enter a valid office email address."}),400
    if len(password)<12: return jsonify({"error":"Password must be at least 12 characters."}),400
    if len(password)>200: return jsonify({"error":"Password is too long."}),400
    conn=connect()
    try:
        cur=conn.cursor()
        cur.execute("SELECT COUNT(*),COALESCE(SUM(ip_address=%s),0) FROM audit_logs WHERE event_type='SIGNUP_REQUESTED' AND created_at>NOW()-INTERVAL 1 HOUR",
            (request.headers.get("X-Forwarded-For",request.remote_addr)[:64],))
        total,from_ip=cur.fetchone()
        if total>=SIGNUP_MAX_PER_HOUR or from_ip>=SIGNUP_MAX_PER_IP_HOUR:
            cur.close(); return jsonify({"error":"Too many sign-up requests. Please try again later."}),429
        password_hash=generate_password_hash(password)
        cur.execute("SELECT COUNT(*) FROM users WHERE LOWER(email)=%s OR LOWER(username)=%s",(email,email)); exists=cur.fetchone()[0]>0
        if not exists:
            try: cur.execute("INSERT INTO signup_requests(email,full_name,password_hash) VALUES(%s,%s,%s)",(email,full,password_hash)); conn.commit()
            except mysql.connector.IntegrityError: conn.rollback(); exists=True
        cur.close()
    finally: conn.close()
    audit_event("SIGNUP_REQUESTED","signup",email,{"duplicate":exists},user={"username":email})
    # Same answer for new and already known emails, so this form cannot be used to find out who has an account.
    return jsonify({"ok":True,"message":"Request sent. You can sign in after an admin approves your account."}),202

@app.get("/api/signups")
@roles_required("admin")
def list_signups():
    conn=connect()
    try:
        cur=conn.cursor(dictionary=True); cur.execute("SELECT id,email,full_name AS fullName,created_at AS createdAt FROM signup_requests ORDER BY id"); rows=cur.fetchall(); cur.close()
        for r in rows:
            if r.get("createdAt"): r["createdAt"]=r["createdAt"].isoformat()
        return jsonify({"signups":rows})
    finally: conn.close()

@app.post("/api/signups/<int:signup_id>/approve")
@roles_required("admin")
def approve_signup(signup_id):
    role=(request.get_json(silent=True) or {}).get("role","viewer")
    if role not in ("admin","editor","viewer"): return jsonify({"error":"Invalid role."}),400
    conn=connect()
    try:
        cur=conn.cursor(); cur.execute("SELECT email,full_name,password_hash FROM signup_requests WHERE id=%s FOR UPDATE",(signup_id,)); row=cur.fetchone()
        if not row: conn.rollback(); return jsonify({"error":"This request was already handled."}),404
        cur.execute("SELECT COUNT(*) FROM users WHERE LOWER(email)=%s OR LOWER(username)=%s",(row[0],row[0]))
        if cur.fetchone()[0]: conn.rollback(); return jsonify({"error":"A user with this email already exists. Reject this request."}),409
        cur.execute("INSERT INTO users(username,email,full_name,password_hash,role) VALUES(%s,%s,%s,%s,%s)",(row[0],row[0],row[1],row[2],role))
        cur.execute("DELETE FROM signup_requests WHERE id=%s",(signup_id,)); conn.commit(); cur.close()
    except mysql.connector.IntegrityError: conn.rollback(); return jsonify({"error":"A user with this email already exists. Reject this request."}),409
    finally: conn.close()
    audit_event("SIGNUP_APPROVED","user",row[0],{"role":role})
    return jsonify({"ok":True})

@app.post("/api/signups/<int:signup_id>/reject")
@roles_required("admin")
def reject_signup(signup_id):
    conn=connect()
    try:
        cur=conn.cursor(); cur.execute("SELECT email FROM signup_requests WHERE id=%s FOR UPDATE",(signup_id,)); row=cur.fetchone()
        if not row: conn.rollback(); return jsonify({"error":"This request was already handled."}),404
        cur.execute("DELETE FROM signup_requests WHERE id=%s",(signup_id,)); conn.commit(); cur.close()
    finally: conn.close()
    audit_event("SIGNUP_REJECTED","signup",row[0])
    return jsonify({"ok":True})

@app.post("/api/auth/login")
def auth_login():
    data=request.get_json(silent=True) or {}; login_id=str(data.get("username", "")).strip(); password=str(data.get("password", "")); otp=str(data.get("otp", "")).strip()
    if not login_id or not password: return jsonify({"error":"Email and password are required."}),400
    is_email="@" in login_id
    if is_email: login_id=login_id.lower()
    username=login_id[:80]  # key used for lockout + audit until the account is found
    ip=request.headers.get("X-Forwarded-For",request.remote_addr).split(',')[0].strip()[:64]
    lock=get_lock_state(username,ip)
    if lock and lock[1] and lock[1] > datetime.now():
        audit_event("LOGIN_BLOCKED",details={"reason":"account_ip_lockout"},user={"username":username})
        return jsonify({"error":"Too many failed attempts. Try again after the lockout period."}),429
    conn=connect()
    try:
        cur=conn.cursor(); sql="SELECT id,username,full_name,password_hash,role,is_active,totp_secret,totp_enabled FROM users WHERE "+("(LOWER(email)=%s OR LOWER(username)=%s) ORDER BY email IS NULL LIMIT 1" if is_email else "username=%s")
        cur.execute(sql,(login_id,login_id) if is_email else (login_id,)); row=cur.fetchone(); cur.close()
        if not row and is_email and signup_is_pending(conn,login_id,password):
            audit_event("LOGIN_PENDING_APPROVAL",user={"username":username})
            return jsonify({"error":"Your account is waiting for admin approval."}),403
        if not row or not row[5] or not check_password_hash(row[3],password):
            record_login_failure(username,ip); audit_event("LOGIN_FAILED",details={"reason":"invalid_credentials"},user={"username":username})
            return jsonify({"error":"Invalid email or password."}),401
        if row[4] == "admin" and row[7]:
            if not otp:
                session.clear(); session["pending_2fa_user_id"]=row[0]; session["pending_2fa_username"]=row[1]
                return jsonify({"requires2FA":True,"message":"Enter the 6-digit authenticator code."}),200
            try: secret=decrypt_totp_secret(row[6])
            except Exception: return jsonify({"error":"2FA configuration error. Contact system administrator."}),500
            if not pyotp.TOTP(secret).verify(otp, valid_window=1):
                record_login_failure(username,ip); audit_event("LOGIN_2FA_FAILED",details={"reason":"invalid_totp"},user={"username":username})
                return jsonify({"error":"Invalid authenticator code."}),401
        clear_login_failures(username,ip)
        session.clear(); session.permanent=True; session["user_id"]=row[0]; session["username"]=row[1]; session["full_name"]=row[2]; session["role"]=row[4]
        audit_event("LOGIN_SUCCESS",details={"role":row[4]},user=current_user())
        return jsonify({"ok":True,"user":current_user()})
    finally: conn.close()

@app.post("/api/auth/logout")
@login_required
def auth_logout():
    audit_event("LOGOUT")
    session.clear(); return jsonify({"ok":True})

@app.get("/api/auth/me")
def auth_me():
    user=current_user()
    return (jsonify({"authenticated":True,"user":user}) if user else (jsonify({"authenticated":False}),401))

@app.post("/api/auth/change-password")
@login_required
def change_password():
    d=request.get_json(silent=True) or {}; current=str(d.get("currentPassword","")); new=str(d.get("newPassword",""))
    if len(new)<12: return jsonify({"error":"New password must be at least 12 characters."}),400
    if new==current: return jsonify({"error":"New password must be different from the current one."}),400
    conn=connect()
    try:
        cur=conn.cursor(); cur.execute("SELECT password_hash FROM users WHERE id=%s AND is_active=TRUE",(session["user_id"],)); row=cur.fetchone()
        if not row or not check_password_hash(row[0],current):
            cur.close(); audit_event("PASSWORD_CHANGE_FAILED",details={"reason":"wrong_current_password"})
            return jsonify({"error":"Current password is incorrect."}),400
        cur.execute("UPDATE users SET password_hash=%s WHERE id=%s",(generate_password_hash(new),session["user_id"])); conn.commit(); cur.close()
    finally: conn.close()
    audit_event("PASSWORD_CHANGED","user",session["user_id"])
    return jsonify({"ok":True,"message":"Password changed."})

@app.post("/api/auth/2fa/setup")
@roles_required("admin")
def setup_2fa():
    secret=pyotp.random_base32(); encrypted=encrypt_totp_secret(secret)
    conn=connect()
    try:
        cur=conn.cursor(); cur.execute("UPDATE users SET totp_secret=%s,totp_enabled=FALSE WHERE id=%s",(encrypted,session["user_id"])); conn.commit(); cur.close()
    finally: conn.close()
    uri=pyotp.TOTP(secret).provisioning_uri(name=session["username"],issuer_name="Meeting Hub")
    audit_event("ADMIN_2FA_SETUP_STARTED",details={"method":"TOTP"})
    return jsonify({"secret":secret,"otpauthUri":uri,"message":"Add this secret to an authenticator app, then verify a code to enable 2FA."})

@app.post("/api/auth/2fa/confirm")
@roles_required("admin")
def confirm_2fa():
    code=str((request.get_json(silent=True) or {}).get("code","" )).strip()
    conn=connect()
    try:
        cur=conn.cursor(); cur.execute("SELECT totp_secret FROM users WHERE id=%s",(session["user_id"],)); row=cur.fetchone(); cur.close()
        if not row or not row[0]: return jsonify({"error":"Start 2FA setup first."}),400
        if not pyotp.TOTP(decrypt_totp_secret(row[0])).verify(code,valid_window=1): return jsonify({"error":"Invalid code. Try again."}),400
        cur=conn.cursor(); cur.execute("UPDATE users SET totp_enabled=TRUE WHERE id=%s",(session["user_id"],)); conn.commit(); cur.close()
    finally: conn.close()
    audit_event("ADMIN_2FA_ENABLED",details={"method":"TOTP"})
    return jsonify({"ok":True,"message":"Two-factor authentication enabled."})

@app.get("/api/audit-logs")
@roles_required("admin")
def get_audit_logs():
    limit=min(max(int(request.args.get("limit", "200")),1),1000)
    conn=connect()
    try:
        cur=conn.cursor(dictionary=True); cur.execute("SELECT id,username,event_type,entity_type,entity_id,details,ip_address,created_at FROM audit_logs ORDER BY id DESC LIMIT %s",(limit,)); rows=cur.fetchall(); cur.close()
        for r in rows:
            if r.get("created_at"): r["created_at"]=r["created_at"].isoformat()
            if isinstance(r.get("details"),str):
                try:r["details"]=json.loads(r["details"])
                except Exception:pass
        return jsonify({"logs":rows})
    finally: conn.close()

@app.get("/api/users")
@roles_required("admin")
def list_users():
    conn=connect()
    try:
        cur=conn.cursor(dictionary=True); cur.execute("SELECT id,username,email,full_name AS fullName,role,is_active AS isActive,created_at AS createdAt FROM users ORDER BY full_name"); rows=cur.fetchall(); cur.close()
        for r in rows:
            if r.get("createdAt"): r["createdAt"]=r["createdAt"].isoformat()
        return jsonify({"users":rows})
    finally: conn.close()

@app.post("/api/users")
@roles_required("admin")
def create_user():
    d=request.get_json(silent=True) or {}; email=normalize_email(d.get("email")); full=str(d.get("fullName","")).strip(); password=str(d.get("password", "")); role=d.get("role","viewer")
    if not email: return jsonify({"error":"Enter a valid office email address. It is the user's login username."}),400
    if len(email)>80: return jsonify({"error":"Email is too long (maximum 80 characters)."}),400
    username=email
    if not full or len(password)<12 or role not in ("admin","editor","viewer"):
        return jsonify({"error":"Provide email, full name, valid role and a password of at least 12 characters."}),400
    conn=connect()
    try:
        cur=conn.cursor()
        cur.execute("SELECT COUNT(*) FROM users WHERE LOWER(email)=%s OR LOWER(username)=%s",(email,email))
        if cur.fetchone()[0]: cur.close(); return jsonify({"error":"A user with this email already exists."}),409
        if password_in_use(cur,password): cur.close(); return jsonify({"error":"This password is already used by another user. Give each employee a different password."}),409
        cur.execute("INSERT INTO users(username,email,full_name,password_hash,role) VALUES(%s,%s,%s,%s,%s)",(username,email,full,generate_password_hash(password),role))
        cur.execute("DELETE FROM signup_requests WHERE email=%s",(email,)); conn.commit(); cur.close()  # the admin handled it by hand
        audit_event("USER_CREATED","user",email,{"role":role})
        return jsonify({"ok":True}),201
    except mysql.connector.IntegrityError: conn.rollback(); return jsonify({"error":"A user with this email already exists."}),409
    finally: conn.close()

@app.patch("/api/users/<int:user_id>")
@roles_required("admin")
def update_user(user_id):
    d=request.get_json(silent=True) or {}; fields=[]; vals=[]
    if "role" in d:
        if d["role"] not in ("admin","editor","viewer"): return jsonify({"error":"Invalid role."}),400
        fields.append("role=%s"); vals.append(d["role"])
    if "isActive" in d: fields.append("is_active=%s"); vals.append(bool(d["isActive"]))
    if "email" in d:
        email=normalize_email(d["email"])
        if not email: return jsonify({"error":"Enter a valid office email address."}),400
        if len(email)>80: return jsonify({"error":"Email is too long (maximum 80 characters)."}),400
        fields.append("email=%s"); vals.append(email)
        fields.append("username=%s"); vals.append(email)  # email is the login username
    if "fullName" in d:
        full=str(d["fullName"]).strip()
        if not full: return jsonify({"error":"Full name cannot be empty."}),400
        fields.append("full_name=%s"); vals.append(full)
    if d.get("password"):
        if len(d["password"])<12: return jsonify({"error":"Password must be at least 12 characters."}),400
        fields.append("password_hash=%s"); vals.append(generate_password_hash(d["password"]))
    if not fields: return jsonify({"error":"No changes supplied."}),400
    if user_id==session.get("user_id") and d.get("isActive") is False: return jsonify({"error":"You cannot deactivate your own account."}),400
    conn=connect()
    try:
        cur=conn.cursor()
        if "email" in d:
            cur.execute("SELECT COUNT(*) FROM users WHERE id<>%s AND (LOWER(email)=%s OR LOWER(username)=%s)",(user_id,normalize_email(d["email"]),normalize_email(d["email"])))
            if cur.fetchone()[0]: cur.close(); return jsonify({"error":"Another user already has this email."}),409
        if d.get("password") and password_in_use(cur,d["password"],exclude_user_id=user_id):
            cur.close(); return jsonify({"error":"This password is already used by another user. Choose a different one."}),409
        cur.execute("UPDATE users SET "+", ".join(fields)+" WHERE id=%s",(*vals,user_id)); conn.commit(); changed=cur.rowcount; cur.close()
        if not changed: return jsonify({"error":"User not found or no change."}),404
        audit_event("USER_UPDATED","user",user_id,{"fields":[k for k in d.keys() if k!="password"]+(["password"] if d.get("password") else [])})
        return jsonify({"ok":True})
    except mysql.connector.IntegrityError: conn.rollback(); return jsonify({"error":"Another user already has this email."}),409
    finally: conn.close()

@app.get("/api/users/directory")
@roles_required("admin","editor")
def users_directory():
    # Names only, used by the "who can see this row" picker in the MOM form.
    conn=connect()
    try:
        cur=conn.cursor(dictionary=True); cur.execute("SELECT id,full_name AS fullName,username FROM users WHERE is_active=TRUE ORDER BY full_name"); rows=cur.fetchall(); cur.close()
        return jsonify({"users":rows})
    finally: conn.close()

@app.get("/api/meetings")
@login_required
def get_meetings():
    # Drafts are private: only the user who created a draft ever receives it.
    conn=connect()
    try:
        cur=conn.cursor(); cur.execute(f"SELECT {MEETING_COLS} FROM meetings WHERE record_state='final' OR owner_user_id=%s ORDER BY meeting_date DESC,created_at DESC",(session["user_id"],))
        rows=[serialize_row(r) for r in cur.fetchall()]; attach_restricted_names(cur,rows); cur.close(); return jsonify({"meetings":rows})
    finally: conn.close()

@app.post("/api/meetings")
@roles_required("admin","editor")
def create_meeting():
    data=request.get_json(silent=True) or {}; state="draft" if data.get("state")=="draft" else "final"; conn=connect()
    try:
        cur=conn.cursor(); normalize_meeting(data,state); sanitize_restrictions(cur,data); insert_meeting(cur,data,state,session["user_id"]); conn.commit(); cur.close()
        audit_event("MEETING_DRAFT_SAVED" if state=="draft" else "MEETING_CREATED","meeting",data["id"],{"name":data.get("name")})
        return jsonify({"ok":True,"id":data["id"],"state":state}),201
    except (ValueError,Error) as exc: conn.rollback(); return jsonify({"error":str(exc)}),400
    finally: conn.close()

@app.put("/api/meetings/<meeting_id>")
@roles_required("admin","editor")
def update_meeting(meeting_id):
    data=request.get_json(silent=True) or {}; data["id"]=meeting_id; state="draft" if data.get("state")=="draft" else "final"; conn=connect()
    try:
        cur=conn.cursor(); row=lock_meeting_row(cur,meeting_id)
        if not row or (row[0]=="draft" and row[1]!=session["user_id"]):
            conn.rollback(); return jsonify({"error":"Meeting not found."}),404          # other people's drafts are invisible
        if row[0]=="final":
            conn.rollback(); audit_event("MEETING_EDIT_BLOCKED","meeting",meeting_id,{"reason":"final_locked"})
            return jsonify({"error":"This meeting is final and can no longer be edited."}),403
        normalize_meeting(data,state); sanitize_restrictions(cur,data)
        if not update_draft_row(cur,data,state): conn.rollback(); return jsonify({"error":"This meeting is final and can no longer be edited."}),403
        conn.commit(); cur.close()
        audit_event("MEETING_DRAFT_SAVED" if state=="draft" else "MEETING_FINALIZED","meeting",meeting_id,{"name":data.get("name")})
        return jsonify({"ok":True,"state":state})
    except (ValueError,Error) as exc: conn.rollback(); return jsonify({"error":str(exc)}),400
    finally: conn.close()

@app.patch("/api/meetings/<meeting_id>/actions/<action_id>")
@login_required
def update_action_status(meeting_id, action_id):
    """Only an action's status may change on a final MOM (needed by the Action Tracker); nothing else is editable."""
    status=(request.get_json(silent=True) or {}).get("status")
    if status not in ("Open","In Progress","Completed"): return jsonify({"error":"Invalid status."}),400
    conn=connect()
    try:
        cur=conn.cursor(); cur.execute("SELECT actions_json,record_state,owner_user_id FROM meetings WHERE id=%s FOR UPDATE",(meeting_id,)); row=cur.fetchone()
        if not row or (row[1]=="draft" and row[2]!=session["user_id"]): conn.rollback(); return jsonify({"error":"Meeting not found."}),404
        if row[1]=="draft": conn.rollback(); return jsonify({"error":"Save the meeting first; draft actions are not tracked."}),400
        actions=row[0] if isinstance(row[0],list) else json.loads(row[0] or "[]"); hit=next((a for a in actions if a.get("id")==action_id),None)
        if not hit or not can_see_action(hit,session["user_id"],row[2]): conn.rollback(); return jsonify({"error":"Action not found."}),404
        if session.get("role") not in ("admin","editor") and session["user_id"] not in (hit.get("assigneeIds") or []):
            conn.rollback(); return jsonify({"error":"You can only update the status of actions assigned to you."}),403
        old=hit.get("status"); hit["status"]=status
        cur.execute("UPDATE meetings SET actions_json=%s WHERE id=%s",(json.dumps(actions,ensure_ascii=False),meeting_id)); conn.commit(); cur.close()
        audit_event("ACTION_STATUS_UPDATED","meeting",meeting_id,{"action":action_id,"from":old,"to":status})
        return jsonify({"ok":True})
    finally: conn.close()

@app.post("/api/meetings/<meeting_id>/actions/<action_id>/ack")
@login_required
def acknowledge_action(meeting_id, action_id):
    """An assigned user confirms they have seen and accepted the action. Works on final (locked) MOMs."""
    conn=connect()
    try:
        cur=conn.cursor(); cur.execute("SELECT actions_json,record_state,owner_user_id FROM meetings WHERE id=%s FOR UPDATE",(meeting_id,)); row=cur.fetchone()
        uid=session["user_id"]
        if not row or (row[1]=="draft" and row[2]!=uid): conn.rollback(); return jsonify({"error":"Meeting not found."}),404
        if row[1]=="draft": conn.rollback(); return jsonify({"error":"This meeting is still a draft."}),400
        actions=row[0] if isinstance(row[0],list) else json.loads(row[0] or "[]"); hit=next((a for a in actions if a.get("id")==action_id),None)
        if not hit or not can_see_action(hit,uid,row[2]): conn.rollback(); return jsonify({"error":"Action not found."}),404
        if uid not in (hit.get("assigneeIds") or []): conn.rollback(); return jsonify({"error":"This action is not assigned to you."}),403
        acks=hit.setdefault("acks",[])
        if not any(k.get("userId")==uid for k in acks):
            acks.append({"userId":uid,"at":datetime.now(timezone.utc).isoformat(timespec="seconds")})
            cur.execute("UPDATE meetings SET actions_json=%s WHERE id=%s",(json.dumps(actions,ensure_ascii=False),meeting_id)); conn.commit()
            audit_event("ACTION_ACKNOWLEDGED","meeting",meeting_id,{"action":action_id})
        else: conn.rollback()
        cur.close(); return jsonify({"ok":True})
    finally: conn.close()

@app.delete("/api/meetings/<meeting_id>")
@roles_required("admin","editor")
def delete_meeting(meeting_id):
    conn=connect()
    try:
        cur=conn.cursor(); row=lock_meeting_row(cur,meeting_id)
        if not row or (row[0]=="draft" and row[1]!=session["user_id"]): conn.rollback(); return jsonify({"error":"Meeting not found."}),404
        if row[0]=="final" and session.get("role")!="admin": conn.rollback(); return jsonify({"error":"Only an admin can delete a final meeting."}),403
        cur.execute("DELETE FROM meetings WHERE id=%s",(meeting_id,)); conn.commit(); cur.close()
        audit_event("MEETING_DRAFT_DELETED" if row[0]=="draft" else "MEETING_DELETED","meeting",meeting_id)
        return jsonify({"ok":True})
    finally: conn.close()

@app.post("/api/meetings/import")
@roles_required("admin")
def import_meetings():
    payload=request.get_json(silent=True) or {}; meetings=payload.get("meetings")
    if not isinstance(meetings,list): return jsonify({"error":"meetings must be a list"}),400
    conn=connect(); imported=skipped=0
    try:
        cur=conn.cursor()
        for m in meetings:
            state="draft" if isinstance(m,dict) and m.get("state")=="draft" else "final"; normalize_meeting(m,state); sanitize_restrictions(cur,m,keep_acks=True)
            row=lock_meeting_row(cur,m["id"])
            if row and (row[0]=="final" or row[1]!=session["user_id"]): skipped+=1; continue   # never overwrite a final MOM or someone's draft
            if row: update_draft_row(cur,m,state)
            else: insert_meeting(cur,m,state,session["user_id"])
            imported+=1
        conn.commit(); cur.close(); audit_event("MEETINGS_IMPORTED","meeting",None,{"count":imported,"skipped":skipped}); return jsonify({"ok":True,"count":imported,"skipped":skipped})
    except (ValueError,Error) as exc: conn.rollback(); return jsonify({"error":str(exc)}),400
    finally: conn.close()


@app.get("/api/admin/system-check")
@roles_required("admin")
def admin_system_check():
    # Read-only checks: database connectivity, admin 2FA enrollment, and latest job logs.
    result = {"database": False, "admin_2fa": False, "backup_log": None, "restore_log": None}
    try:
        c = connect(); cur = c.cursor()
        cur.execute("SELECT totp_enabled FROM users WHERE id=%s", (session["user_id"],))
        row = cur.fetchone(); result["admin_2fa"] = bool(row and row[0])
        cur.close(); c.close(); result["database"] = True
    except Exception:
        pass
    for key, filename in (("backup_log", "database-backup.log"), ("restore_log", "restore-test.log")):
        path = BASE_DIR / "logs" / filename
        if path.exists():
            try: result[key] = path.read_text(encoding="utf-8", errors="replace")[-4000:]
            except OSError: result[key] = "Unable to read log"
    return jsonify(result)

@app.post("/api/admin/run-backup")
@roles_required("admin")
def admin_run_backup():
    script = BASE_DIR / "backup_database.bat"
    if not script.exists(): return jsonify({"error": "Backup script not found."}), 404
    try:
        p = subprocess.run(["cmd.exe", "/c", str(script)], cwd=BASE_DIR, capture_output=True, text=True, timeout=900, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        audit_event("ADMIN_BACKUP_RUN", details={"returncode": p.returncode})
        return jsonify({"ok": p.returncode == 0, "output": (p.stdout + "\n" + p.stderr)[-6000:]}), (200 if p.returncode == 0 else 500)
    except subprocess.TimeoutExpired:
        return jsonify({"error": "Backup timed out after 15 minutes. Check the backup log."}), 504

@app.post("/api/admin/run-restore-test")
@roles_required("admin")
def admin_run_restore_test():
    script = BASE_DIR / "test_restore_database.bat"
    if not script.exists(): return jsonify({"error": "Restore test script not found."}), 404
    try:
        p = subprocess.run(["cmd.exe", "/c", str(script)], cwd=BASE_DIR, capture_output=True, text=True, timeout=1800, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        audit_event("ADMIN_RESTORE_TEST_RUN", details={"returncode": p.returncode})
        return jsonify({"ok": p.returncode == 0, "output": (p.stdout + "\n" + p.stderr)[-6000:]}), (200 if p.returncode == 0 else 500)
    except subprocess.TimeoutExpired:
        return jsonify({"error": "Restore test timed out after 30 minutes. Check the restore log."}), 504

@app.get("/admin-system-check.html")
@roles_required("admin")
def admin_system_page(): return send_from_directory(BASE_DIR, "admin-system-check.html")

@app.get("/")
def home(): return send_from_directory(BASE_DIR,"index.html")
@app.get("/<path:filename>")
def static_files(filename):
    # Never expose .env, Python source, SQL schema, backups, or other server files.
    if filename not in {"styles.css", "app.js", "admin-users.html", "favicon.ico"}:
        return jsonify({"error": "Not found."}), 404
    return send_from_directory(BASE_DIR, filename)

if __name__=="__main__":
    try: initialize_database(); print(f"MySQL database '{DB_CONFIG['database']}' is ready.")
    except Error as exc: raise SystemExit(f"MySQL connection/setup failed: {exc}")
    if not os.getenv("FLASK_SECRET_KEY"): print("WARNING: Set a persistent FLASK_SECRET_KEY in .env before production deployment.")
    app.run(host="127.0.0.1" if os.getenv("BEHIND_HTTPS_PROXY","false").lower()=="true" else "0.0.0.0",port=int(os.getenv("PORT","5001")),debug=False)
