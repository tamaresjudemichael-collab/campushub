# CampusHub User Guide

CampusHub has separate dashboards for administrators, teachers, and students. Sign in with the account provided by your school. Use **Sign out** when you finish on a shared computer.

## Administrator

- **Dashboard and reports:** Review school totals and use report filters. Export or print only the records you are authorized to view.
- **Students and teachers:** Search the list, open a record, or use the add/edit controls. Confirm before changing an account's active status.
- **Academic management:** Maintain academic years, subjects, sections, enrollments, teacher assignments, and schedules. Keep the relevant academic year active before making assignments.
- **Grades and announcements:** Review published academic information and create announcements for the intended audience.
- **Attendance:** Open the attendance station, choose an available camera, and start scanning. Review the result panel and recent scans.
- **Notifications:** Select the bell to see recent notices. Mark one notice or all notices as read; use **Load older** for history.
- **Users and roles:** Change a user's role only when the correct student or teacher profile exists. The last active administrator cannot be disabled or demoted.
- **Audit log:** Review recorded account and academic actions. Audit entries are read-only.
- **Backups:** Select **Create backup** to save a protected local SQL backup. Downloads require an administrator session. Restore replaces database contents: first take a current backup, inspect the chosen backup, enter your current administrator password, type the exact confirmation shown, and confirm the browser prompt. Do not restore unless you intend to replace current records.
- **System settings:** Configure institution and system names, the default active academic year, late threshold, maintenance mode, and in-app notifications.

## Teacher

- **Classes and students:** View assigned classes and the enrolled students available to those assignments.
- **Grades:** Encode or submit grades only for your assigned classes. Follow the displayed grading-period and submission status.
- **Attendance:** Choose a listed webcam and scan a student's QR ID during an eligible scheduled class. The system displays the scan result.
- **Reports and notifications:** Review data for assigned classes and notices relevant to your account.

## Student

- **Profile and Student ID:** Review your profile and open the digital ID. Use the download or print controls to keep a copy.
- **Grades:** Review your own submitted or finalized grades by subject, period, and year. Draft grades are not included in the student view.
- **Attendance and announcements:** Review your own attendance history and announcements intended for students.
- **Notifications:** Select the bell to read notices addressed to your account and mark them as read.

## Camera access

Allow camera access in the browser, then select the desired built-in or USB webcam. Camera access works on `localhost` during development. A deployed site needs HTTPS. If the camera list is empty, allow permission and refresh the list.
