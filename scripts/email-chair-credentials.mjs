import nodemailer from 'nodemailer'

const email = 'chaircqst@iitmandi.ac.in'
const password = process.env.CHAIR_PASSWORD
const loginUrl = 'http://172.18.72.31:3000/login'
const gmailUser = process.env.GMAIL_USER
const gmailPass = process.env.GMAIL_APP_PASSWORD

if (!password || !gmailUser || !gmailPass) {
  console.error('CHAIR_PASSWORD, GMAIL_USER and GMAIL_APP_PASSWORD are required')
  process.exit(1)
}

const transporter = nodemailer.createTransport({
  service: 'gmail',
  auth: { user: gmailUser, pass: gmailPass },
})

const info = await transporter.sendMail({
  from: `"CQST Portal" <${gmailUser}>`,
  to: email,
  subject: 'CQST Portal chair account — sign-in details',
  text:
    'Your CQST Portal chair account is ready.\n\n' +
    `Sign in: ${loginUrl}\n` +
    `Email: ${email}\n` +
    `Temporary password: ${password}\n\n` +
    'Change the password after signing in. The portal will then ask you to enrol ' +
    'an authenticator app (TOTP) because the chair account requires MFA.\n\n' +
    'This is the responsibility account for the chair role. It cannot be used as a ' +
    'research guide; use your personal professor account for guiding students.\n',
  html: `
    <div style="font-family:Helvetica,Arial,sans-serif;color:#12233B;line-height:1.6">
      <p style="font:700 13px Georgia,serif;letter-spacing:.06em;color:#0B2545">INDIAN INSTITUTE OF TECHNOLOGY MANDI</p>
      <p style="font-size:11px;color:#3E5670;margin-top:2px">Mandi - 175 001 (H.P.), India · www.iitmandi.ac.in</p>
      <p style="font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:#8A6A2F">Centre for Quantum Science and Technologies</p>
      <h2 style="font-family:Georgia,serif;color:#0B2545;margin-top:18px">Chair account ready</h2>
      <p>Your CQST Portal chair account is ready.</p>
      <table cellpadding="6" style="border-collapse:collapse;font-size:13px">
        <tr><td style="color:#7C8FA5">Sign in</td><td><a href="${loginUrl}">${loginUrl}</a></td></tr>
        <tr><td style="color:#7C8FA5">Email</td><td><strong>${email}</strong></td></tr>
        <tr><td style="color:#7C8FA5">Temporary password</td><td><code style="background:#F6F3EA;padding:2px 6px">${password}</code></td></tr>
      </table>
      <p>Change the password after signing in. The portal will then ask you to enrol an authenticator app (TOTP) because the chair account requires MFA.</p>
      <p style="font-size:12px;color:#7C8FA5">This is the responsibility account for the chair role. It cannot be used as a research guide; use your personal professor account for guiding students.</p>
    </div>`,
})

console.log('chair credential email sent:', info.messageId)
