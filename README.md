# Meeting Hub — Central MySQL Edition

This build uses the existing Meeting Hub interface with a Python Flask API and a central MySQL database. It does not use browser localStorage as the primary data store.

## 1. Requirements
- Windows PC to host the portal (preferably an always-on company server)
- Python 3.10 or newer
- MySQL Server 8.0 or compatible MariaDB
- MySQL Workbench (recommended for setup)

## 2. Install MySQL
Install/start MySQL Server on the host PC. Keep MySQL listening on the host only or on the trusted company LAN. Do not expose port 3306 to the public internet.

Open MySQL Workbench and run the following as a MySQL administrator. This creates the database, application user, and permissions:

```sql
CREATE DATABASE IF NOT EXISTS meeting_hub
  CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE USER IF NOT EXISTS 'meeting_hub_app'@'localhost'
  IDENTIFIED BY 'REPLACE_WITH_A_STRONG_PASSWORD';

GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, INDEX
  ON meeting_hub.* TO 'meeting_hub_app'@'localhost';

FLUSH PRIVILEGES;
```

If Flask and MySQL are on different computers, create a dedicated MySQL account restricted to the Flask server's LAN IP (rather than `%` where possible), and configure MySQL network access/firewall securely.

## 3. Configure the portal
1. Extract this folder to a permanent location, e.g. `D:\MeetingHub`.
2. Copy `.env.example` and rename the copy to `.env`.
3. Open `.env` and set `DB_USER`, `DB_PASSWORD`, `DB_HOST`, and `DB_NAME` to match your MySQL setup. For MySQL on the same PC, use `DB_HOST=127.0.0.1`.
4. Double-click `start.bat`. It creates a Python virtual environment, installs the required packages, and starts Flask.
5. Open `http://127.0.0.1:5001`.
6. Check `http://127.0.0.1:5001/api/health`. It should return `ok: true`.

The SQL above creates the database and grants the application account access. The Flask app creates the meetings table automatically at startup. Alternatively, run `schema.sql` in Workbench as an administrator before starting Flask.

## 4. Share with employees on the company LAN
1. Keep the host PC and Flask process running.
2. Find the host PC's LAN IPv4 address using `ipconfig`.
3. Allow inbound TCP port 5001 in Windows Defender Firewall, limited to the Private/company network.
4. Employees open `http://HOST-LAN-IP:5001` in their browser. Example: `http://192.168.1.20:5001`.
5. All employees must use the same host URL. Do not give each user a separate extracted copy and expect the data to synchronize.

The portal refreshes shared data every 15 seconds while the page is visible and the meeting form is closed. Users can also refresh the browser manually.

## 5. Data stored in MySQL
Meeting information, meeting reference/date/time, facilitator, venue, remarks, present/absent members, recorded-by details, and action rows (topics, decisions, department, owner, timeline, due date, status).

## 6. Daily MySQL backup policy — 365 days, two remote destinations

This package includes a PowerShell backup runner. It creates a timestamped SQL dump, keeps a local recovery copy, copies the dump to **both** configured UNC destinations, and compares SHA-256 hashes to verify each remote copy. It removes matching SQL backups older than 365 days from the local and remote backup folders, but only after both remote copies succeed. If either remote destination fails, the task reports failure and retains the local dump.

### 6.1 Configure the two destinations

Edit `.env` and replace the example paths with two different UNC paths. Example only:

```env
BACKUP_RETENTION_DAYS=365
BACKUP_NETWORK_PATH=\\FILESERVER01\MeetingHub_Backups
BACKUP_SERVER_PATH=\\BACKUPSERVER01\MeetingHub_Database_Backups
```

Create both shared folders first. Grant the Windows account that will run the scheduled task **Modify** permission on both shares and their NTFS folders. Use UNC paths, not mapped drive letters. Keep both destinations on separate storage systems.

### 6.2 Create a dedicated MySQL backup account

Run `setup_mysql_backup_user.sql` in MySQL Workbench as a MySQL administrator after replacing the sample password. Then, in a Windows Command Prompt running as the same Windows account that will run the scheduled task, configure the MySQL encrypted login path (the command prompts for the password; do not put it in a script):

```cmd
mysql_config_editor set --login-path=meetinghubbackup --host=127.0.0.1 --user=meeting_hub_backup --password
```

Make sure `mysql.exe`, `mysql_config_editor.exe`, and `mysqldump.exe` are available in PATH. The backup job uses the `meetinghubbackup` login path and does not read the application database password from `.env`.

### 6.3 Test one backup manually

Double-click `backup_database.bat` or run it from Command Prompt. A successful run must report that both remote copies were verified. Check:

- Local copy: `backups\`
- Log: `logs\database-backup.log`
- Network share: configured `BACKUP_NETWORK_PATH`
- Separate backup server: configured `BACKUP_SERVER_PATH`

If either share is unavailable, the script exits with an error and keeps the local SQL dump. It does not report success unless both remote copies pass SHA-256 verification.

### 6.4 Schedule every day at 2:00 AM

After the manual test succeeds, run `setup_backup_task.bat` as the Windows account that has access to both shares. Enter that Windows account's password when Task Scheduler prompts. The task runs daily at 2:00 AM, even when that account is logged off. Test immediately with:

```cmd
schtasks /Run /TN "Meeting Hub Database Backup"
```

Then inspect `logs\database-backup.log` and verify that the new timestamped SQL file exists in both remote destinations. Re-test after Windows password changes or share permission changes.

### 6.5 Retention and restore

The script retains backups for 365 days and prunes older matching SQL files from all three folders after a successful dual-copy run. To restore, use `restore_database.bat` with the selected SQL file path during a maintenance window, after taking a fresh backup. Restore requires a MySQL account with appropriate restore privileges. Perform a test restore to a separate test database regularly; a backup is not proven usable until restore has been tested.

**Important:** SQL dumps contain meeting and employee information. Restrict share/NTFS access to authorized administrators, enable BitLocker on backup storage where available, and protect the backup server separately. This is a daily logical backup, not point-in-time recovery; changes since the last successful backup may be lost if the primary server fails.

The portal's Export JSON backup is an additional application-level export, not a replacement for MySQL backups.

## 7. Important security note
This package includes employee login and Admin/Editor/Viewer role checks in the application API. HTTPS still requires deployment and testing with the configured reverse proxy. Audit logging, login throttling, multi-factor authentication, and a verified disaster-recovery exercise are not included. Never expose MySQL port 3306 publicly.

The uploaded archive contained a `.env` file with a database password. This cleaned package intentionally excludes it. Rotate/change that password before production use if it was real or reused.

## Files
- `Install_MeetingHub_AutoStart.bat` / `Remove_MeetingHub_AutoStart.bat` / `Stop_MeetingHub.bat`: turn auto start on/off, stop the portal (only this folder's server)
- `run_meetinghub.bat`, `start_hidden.vbs`: background server runner used by auto start
- `First_Time_Setup.bat`: creates the database, the first admin user and turns auto start on
- `index.html`, `styles.css`, `app.js`: existing portal frontend, with database status and shared-data refresh
- `server.py`: Flask API and web server
- `schema.sql`: MySQL schema
- `.env.example`: safe configuration template
- `start.bat`: Windows startup helper
- `backup_database.ps1`, `backup_database.bat`: timestamped dual-destination backup with SHA-256 verification and 365-day retention
- `setup_backup_task.bat`: registers the daily 2:00 AM Windows Scheduled Task
- `setup_mysql_backup_user.sql`: least-privilege MySQL backup account setup
- `restore_database.bat`: manual database restore helper


## Production security controls added

### Failed-login lockout
- Login attempts are tracked by username and source IP in `login_attempts`.
- Default: 5 failed attempts then a 15-minute lockout. Configure `LOGIN_MAX_ATTEMPTS` and `LOGIN_LOCK_MINUTES` in `.env`.

### Audit trail
- `audit_logs` stores successful/failed login, logout, 2FA failures, user create/update, meeting create/update/delete and JSON import events.
- Admins can view recent events at User Management > Recent audit log.
- Treat the database and audit logs as sensitive; restrict DB access and back them up.

### Sign up with admin approval
- **Sign up** on the login page stores a request in `signup_requests`; no user account exists until an Admin approves it in User Management > Sign-up requests (and picks the role).
- Rejecting deletes the request. Limits: 5 requests per IP and 50 in total per hour. Requests, approvals and rejections are in the audit log.

### Admin 2FA (TOTP)
1. Install dependencies with `start.bat` (pyotp and cryptography are included).
2. Generate a Fernet key: `py -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"`.
3. Put it in `.env` as `MOM_2FA_ENCRYPTION_KEY`. Keep it outside backups accessible to ordinary users and store a protected recovery copy.
4. Sign in as Admin, open User Management, click Set up 2FA, add the displayed secret to Microsoft Authenticator/Google Authenticator, then enter the 6-digit code and enable.
5. Subsequent Admin sign-ins require password + authenticator code. The first admin sign-in before enrollment uses the password only, so enroll 2FA immediately after creating the admin account. If the encryption key is lost, stored TOTP secrets cannot be decrypted.

### Monthly restore verification
- Configure a separate MySQL login path named `meetinghubrestore` for a privileged local MySQL account. It needs permission to CREATE and DROP a temporary test database and import the MOM schema/data.
- Configure a local MySQL administrative login path for the Windows account that runs the scheduled task: `mysql_config_editor set --login-path=meetinghubrestore --host=127.0.0.1 --user=root --password`. Enter the local MySQL administrator password when prompted. Keep this Windows account restricted.
- Run `test_restore_database.bat` manually first. It imports the newest local SQL dump into a disposable `meetinghub_restore_test_...` database, checks that the meetings table exists and can be queried, then drops only that temporary database.
- After manual success, run `setup_restore_test_task.bat` as Windows Administrator. It schedules a monthly test on day 1 at 03:00. Review `logs\restore-test.log`.
- The restore test is isolated; it does not overwrite the live `meeting_hub` database.

### Backup requirements
- `backup_database.bat` is scheduled separately using `setup_backup_task.bat`; daily at 02:00.
- Configure both distinct UNC paths in `.env`; grant the Windows Task Scheduler account write/delete permissions on both shares.
- Confirm the daily log says both remote copies were SHA-256 verified. A failed remote copy makes the backup job fail.

### Deployment notes
- Use HTTPS with the provided reverse-proxy configuration and `SESSION_COOKIE_SECURE=true`.
- Use a persistent random `FLASK_SECRET_KEY`; do not rely on the development fallback.
- Run behind a production WSGI server (Waitress) and keep MySQL off the public internet.
- Audit log is application-level logging, not tamper-proof/WORM storage. For stronger assurance, forward logs to a separate protected log server.

## Live System Verification page
After starting the server and signing in as an Admin, open `/admin-system-check.html`.
- **Live MySQL / Login / 2FA** checks the active admin session, MySQL connectivity, and whether the signed-in admin has enrolled TOTP 2FA.
- **Run backup now** executes the existing Windows dual-destination backup script and reports its result. It requires the MySQL `meetinghubbackup` login-path and both configured writable UNC shares.
- **Run restore test now** executes the existing isolated restore-test script. It requires the `meetinghubrestore` MySQL login-path and a valid local backup. It imports into a disposable database, not the production database.
- The page displays the latest backup and restore-test logs. It is Admin-only; do not expose the portal publicly without HTTPS and secure deployment.

These are live checks/actions, not proof of success until run on the actual company server. The browser cannot verify external network shares or MySQL services without the server-side scripts executing successfully.
