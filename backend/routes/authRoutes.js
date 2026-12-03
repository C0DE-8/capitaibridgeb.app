const express = require('express');
const bcrypt = require('bcrypt');
const db = require('../db');
const { sendOTPEmail, sendWelcomeEmail, sendLoginAlertEmail, sendLoginOTPEmail, sendPasswordResetOtpEmail, sendOnboardingSubmittedEmail } = require('../utils/mailer');
const router = express.Router();
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const { logActivity } = require('../utils/activityLogger');
const multer = require('multer');
const path = require('path');

function logAuthDatabaseError(operation, error) {
  const details = {
    code: error?.code,
    errno: error?.errno,
    sqlState: error?.sqlState,
    message: error?.sqlMessage || error?.message
  };
  console.error(`[AUTH DB] ${operation}: ${JSON.stringify(details)}`);
}

function generateOTP() {
  return Math.floor(100000 + Math.random() * 900000).toString();
}

function generateAccountNumber() {
  return '01' + Math.floor(1000000000 + Math.random() * 9000000000);
}
function generateCurrentAccountNumber() {
  return '01' + Math.floor(100000000 + Math.random() * 900000000); // e.g. 01XXXXXXXXX
}
function generateSavingsAccountNumber() {
  return '81' + Math.floor(100000000 + Math.random() * 900000000); // e.g. 81XXXXXXXXX
}

function isAdminAccount(user) {
  return Number(user?.is_admin) === 1;
}

const onboardingStorage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, 'uploads/'),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname);
    const field = file.fieldname.replace(/[^a-z0-9_-]/gi, '');
    cb(null, `kyc_${field}_${Date.now()}_${Math.round(Math.random() * 1e6)}${ext}`);
  }
});

const onboardingUpload = multer({
  storage: onboardingStorage,
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (!file.mimetype.startsWith('image/')) {
      return cb(new Error('Only image uploads are allowed'));
    }
    cb(null, true);
  }
});

const getUploadedPath = (req, field) => {
  const file = req.files?.[field]?.[0];
  return file ? `/uploads/${file.filename}` : '';
};

// User Registration: submit KYC details for admin approval before account numbers are issued.
router.post(
  '/register',
  onboardingUpload.fields([
    { name: 'id_front', maxCount: 1 },
    { name: 'id_back', maxCount: 1 },
    { name: 'face_photo', maxCount: 1 }
  ]),
  async (req, res) => {
    const {
      username,
      password,
      first_name,
      middle_name = '',
      last_name,
      full_name,
      email,
      age,
      work_id,
      id_type,
      phone = '',
      address = ''
    } = req.body;

    const cleanIdType = String(id_type || '').trim();
    const computedFullName = full_name || [first_name, middle_name, last_name].filter(Boolean).join(' ').trim();
    const ageNumber = Number(age);
    const idFront = getUploadedPath(req, 'id_front');
    const idBack = getUploadedPath(req, 'id_back');
    const facePhoto = getUploadedPath(req, 'face_photo');

    if (!username || !password || !email || !first_name || !last_name || !age || !work_id || !cleanIdType) {
      return res.status(400).json({ error: 'Personal details, work ID, ID type, email, username, and password are required' });
    }

    if (!['passport', 'driver_license'].includes(cleanIdType)) {
      return res.status(400).json({ error: 'ID type must be passport or driver_license' });
    }

    if (!Number.isInteger(ageNumber) || ageNumber < 18 || ageNumber > 120) {
      return res.status(400).json({ error: 'Applicant age must be between 18 and 120' });
    }

    if (!idFront || !idBack || !facePhoto) {
      return res.status(400).json({ error: 'ID front, ID back, and face photo are required' });
    }

    try {
      const hashedPassword = await bcrypt.hash(password, 10);

      db.getConnection((connectionErr, connection) => {
        if (connectionErr) {
          logAuthDatabaseError('POST /api/auth/register connection', connectionErr);
          return res.status(500).json({ error: 'Database error' });
        }

        connection.beginTransaction((txErr) => {
          if (txErr) {
            logAuthDatabaseError('POST /api/auth/register begin transaction', txErr);
            connection.release();
            return res.status(500).json({ error: 'Database error' });
          }

          const rollback = (status, body) => connection.rollback(() => {
            connection.release();
            res.status(status).json(body);
          });

          connection.query(
          `INSERT INTO users
            (username, password, full_name, email, is_admin, account_number, email_verified, acct_status)
           VALUES (?, ?, ?, ?, 0, NULL, 0, 'pending')`,
          [username, hashedPassword, computedFullName, email],
          (err, result) => {
            if (err) {
              if (err.code === 'ER_DUP_ENTRY') {
                return rollback(400, { error: 'Username or email already exists' });
              }
              logAuthDatabaseError('POST /api/auth/register user insert', err);
              return rollback(500, { error: 'Database error' });
            }

            const userId = result.insertId;

            connection.query(
              `INSERT INTO user_onboarding
                (user_id, first_name, middle_name, last_name, age, work_id, id_type, id_front_url, id_back_url, face_photo_url, phone, address, status)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`,
              [userId, first_name, middle_name, last_name, ageNumber, work_id, cleanIdType, idFront, idBack, facePhoto, phone, address],
              (kycErr) => {
                if (kycErr) {
                  logAuthDatabaseError('POST /api/auth/register onboarding insert', kycErr);
                  return rollback(500, { error: 'Failed to save onboarding details' });
                }

                const otp = generateOTP();
                const otpExpiresAt = new Date(Date.now() + (parseInt(process.env.OTP_EXPIRY_MINUTES) || 10) * 60000);
                connection.query(
                  'INSERT INTO otps (user_id, otp_code, otp_expires_at) VALUES (?, ?, ?)',
                  [userId, otp, otpExpiresAt],
                  (otpErr) => {
                    if (otpErr) {
                      logAuthDatabaseError('POST /api/auth/register OTP insert', otpErr);
                      return rollback(500, { error: 'Failed to create email verification code' });
                    }

                    connection.commit(async (commitErr) => {
                      if (commitErr) {
                        logAuthDatabaseError('POST /api/auth/register commit', commitErr);
                        return rollback(500, { error: 'Database error' });
                      }

                      connection.release();
                      try {
                        await sendOTPEmail(email, computedFullName, otp);
                      } catch (emailError) {
                        console.error('Registration OTP email failed:', emailError?.message || emailError);
                        return res.status(503).json({
                          error: 'Your application was saved, but the verification email could not be sent. Use Resend code to try again.',
                          registration_created: true
                        });
                      }

                      return res.status(201).json({
                        message: 'We sent a verification code to your email. Verify it to submit your application for admin review.'
                      });
                    });
                  });
              }
            );
          }
          );
        });
      });
    } catch (error) {
      res.status(500).json({ error: 'Registration failed', details: error.message });
    }
  }
);

// Verify registration email OTP. Onboarding remains pending until admin approval.
router.post('/verify-otp', async (req, res) => {
  const { email, otp } = req.body;

  if (!email || !otp) {
    return res.status(400).json({ error: 'Email and OTP are required' });
  }

  let connection;
  let user;

  try {
    connection = await db.promise().getConnection();
    await connection.beginTransaction();

    const [users] = await connection.query(
      'SELECT id, email_verified, full_name, account_number, acct_status FROM users WHERE email = ? LIMIT 1 FOR UPDATE',
      [email]
    );
    if (!users.length) {
      await connection.rollback();
      return res.status(404).json({ error: 'User not found' });
    }

    user = users[0];
    if (Number(user.email_verified) === 1) {
      await connection.rollback();
      return res.status(400).json({ error: 'Email is already verified' });
    }

    const [otps] = await connection.query(
      'SELECT id FROM otps WHERE user_id = ? AND otp_code = ? AND otp_expires_at > NOW() ORDER BY id DESC LIMIT 1',
      [user.id, otp]
    );
    if (!otps.length) {
      await connection.rollback();
      return res.status(400).json({ error: 'Invalid or expired verification code' });
    }

    await connection.query('UPDATE users SET email_verified = 1 WHERE id = ?', [user.id]);
    await connection.query('DELETE FROM otps WHERE user_id = ?', [user.id]);
    await connection.commit();
  } catch (error) {
    if (connection) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        console.error('Registration OTP rollback failed:', rollbackError?.message || rollbackError);
      }
    }
    logAuthDatabaseError('POST /api/auth/verify-otp', error);
    return res.status(500).json({ error: 'Could not verify email. Please try again.' });
  } finally {
    connection?.release();
  }

  if (user.acct_status === 'pending') {
    try {
      await sendOnboardingSubmittedEmail(email, user.full_name);
    } catch (emailError) {
      console.warn('Onboarding submitted email failed:', emailError?.message || emailError);
    }

    return res.json({
      message: 'Email verified. Your application is now waiting for admin approval. You can sign in after it is approved.',
      email_verified: true,
      onboarding_pending: true,
      login_available: false
    });
  }

  if (user.acct_status === 'active' && user.account_number) {
    try {
      await sendWelcomeEmail(email, user.full_name, user.account_number);
    } catch (emailError) {
      console.warn('Welcome email failed after verification:', emailError?.message || emailError);
    }
  }

  return res.json({
    message: 'Email verified. Sign in to continue.',
    email_verified: true,
    onboarding_pending: false,
    login_available: user.acct_status === 'active'
  });
});

// Resend OTP
router.post('/resend-otp', (req, res) => {
  const { email } = req.body;

  if (!email) {
    return res.status(400).json({ error: 'Email is required' });
  }

  // Step 1: Find user
  db.query('SELECT id, full_name, email_verified FROM users WHERE email = ?', [email], (err, users) => {
    if (err) return res.status(500).json({ error: 'Database error' });
    if (users.length === 0) return res.status(404).json({ error: 'User not found' });

    const user = users[0];
    if (user.email_verified) {
      return res.status(400).json({ error: 'Email is already verified' });
    }

    const newOtp = generateOTP();
    const newExpiry = new Date(Date.now() + (parseInt(process.env.OTP_EXPIRY_MINUTES) || 10) * 60000);

    // Step 2: Update or insert OTP
    db.query('DELETE FROM otps WHERE user_id = ?', [user.id], (deleteErr) => {
      if (deleteErr) {
        logAuthDatabaseError('POST /api/auth/resend-otp cleanup', deleteErr);
        return res.status(500).json({ error: 'Failed to prepare a new verification code' });
      }

      db.query(
        'INSERT INTO otps (user_id, otp_code, otp_expires_at) VALUES (?, ?, ?)',
        [user.id, newOtp, newExpiry],
        async (err2) => {
          if (err2) {
            logAuthDatabaseError('POST /api/auth/resend-otp insert', err2);
            return res.status(500).json({ error: 'Failed to save new verification code' });
          }

          try {
            await sendOTPEmail(email, user.full_name, newOtp);
            return res.json({ message: 'A new verification code has been sent to your email' });
          } catch (emailError) {
            console.error('Registration OTP resend email failed:', emailError?.message || emailError);
            return res.status(500).json({ error: 'Failed to send verification email. Please try again.' });
          }
        }
      );
    });
  });
});

// User Login auth/login
router.post('/login', async (req, res) => {
  const { identifier, password, portal = 'user' } = req.body;

  if (!identifier || !password) {
    return res.status(400).json({ error: 'Email/Account Number and password are required' });
  }
  if (!['user', 'admin'].includes(portal)) {
    return res.status(400).json({ error: 'Invalid sign-in portal' });
  }

  db.query(
    'SELECT * FROM users WHERE email = ? OR account_number = ?',
    [identifier, identifier],
    async (err, results) => {
      if (err) {
        logAuthDatabaseError('POST /api/auth/login users lookup', err);
        return res.status(500).json({ error: 'Database error' });
      }
      if (results.length === 0) return res.status(401).json({ error: 'Invalid credentials' });

      const user = results[0];

      if (user.acct_status === 'pending') {
        logActivity(user.id, 'login_failed', 'Onboarding pending approval');
        return res.status(403).json({ error: 'Your onboarding is still pending admin approval' });
      }

      if (user.acct_status === 'rejected') {
        logActivity(user.id, 'login_failed', 'Onboarding rejected');
        return res.status(403).json({ error: 'Your onboarding was rejected. Please contact support.' });
      }

      if (!user.email_verified) {
        logActivity(user.id, 'login_failed', 'Email not verified');
        return res.status(403).json({ error: 'Email not verified' });
      }

      const passwordMatch = await bcrypt.compare(password, user.password);
      if (!passwordMatch) {
        logActivity(user.id, 'login_failed', 'Incorrect password');
        return res.status(401).json({ error: 'Invalid credentials' });
      }

      if ((portal === 'admin') !== isAdminAccount(user)) {
        logActivity(user.id, 'login_failed', `Used the ${portal} sign-in page for the wrong account type`);
        return res.status(403).json({
          error: isAdminAccount(user)
            ? 'Please sign in using the administrator sign-in page'
            : 'This account does not have administrator access'
        });
      }

      try {
        await sendLoginAlertEmail(user.email, user.full_name, req);
        logActivity(user.id, 'login_alert_sent', 'Login alert email sent');
      } catch (e) {
        console.warn('⚠️ Failed to send login alert email:', e.message);
      }

      const loginOTPEnabled = user.login_otp_enabled === 1;

      if (loginOTPEnabled) {
        const otp = Math.floor(100000 + Math.random() * 900000).toString();
        const otpExpiresAt = new Date(Date.now() + (parseInt(process.env.OTP_EXPIRY_MINUTES) || 10) * 60000);

        db.query(
          `INSERT INTO login_otps (user_id, otp_code, otp_expires_at)
           VALUES (?, ?, ?)
           ON DUPLICATE KEY UPDATE otp_code = VALUES(otp_code), otp_expires_at = VALUES(otp_expires_at)`,
          [user.id, otp, otpExpiresAt],
          async (err2) => {
            if (err2) {
              logAuthDatabaseError('POST /api/auth/login OTP insert', err2);
              logActivity(user.id, 'otp_error', 'Failed to store login OTP');
              return res.status(500).json({ error: 'Failed to save login OTP' });
            }

            try {
              await sendLoginOTPEmail(user.email, user.full_name, otp);
              logActivity(user.id, 'otp_sent', 'Login OTP sent');
              return res.json({
                message: 'Login OTP sent to your email. Please verify to complete login.',
                otp_required: true
              });
            } catch (emailErr) {
              logActivity(user.id, 'otp_email_failed', 'Failed to send OTP email');
              return res.status(500).json({ error: 'Failed to send OTP email' });
            }
          }
        );
      } else {
        // No OTP required
        const token = jwt.sign({ id: user.id, is_admin: user.is_admin }, process.env.JWT_SECRET, {
          expiresIn: '7h'
        });

        logActivity(user.id, 'login', 'Login successful (OTP not required)');
        return res.json({
          message: 'Login successful',
          token,
          user: {
            id: user.id,
            username: user.username,
            full_name: user.full_name,
            account_number: user.account_number,
            is_admin: user.is_admin
          }
        });
      }
    }
  );
});

// ✅ Verify Login OTP
router.post('/login/verify-otp', (req, res) => {
  const { email, otp, portal = 'user' } = req.body;

  if (!email || !otp) return res.status(400).json({ error: 'Email and OTP required' });
  if (!['user', 'admin'].includes(portal)) {
    return res.status(400).json({ error: 'Invalid sign-in portal' });
  }

  db.query('SELECT * FROM users WHERE email = ?', [email], (err, users) => {
    if (err) {
      logAuthDatabaseError('POST /api/auth/login/verify-otp user lookup', err);
      return res.status(500).json({ error: 'Database error' });
    }
    if (users.length === 0) return res.status(404).json({ error: 'User not found' });

    const user = users[0];

    if ((portal === 'admin') !== isAdminAccount(user)) {
      logActivity(user.id, 'otp_failed', `Used the ${portal} sign-in page for the wrong account type`);
      return res.status(403).json({
        error: isAdminAccount(user)
          ? 'Please sign in using the administrator sign-in page'
          : 'This account does not have administrator access'
      });
    }

    db.query(
      'SELECT * FROM login_otps WHERE user_id = ? AND otp_code = ? AND otp_expires_at > NOW()',
      [user.id, otp],
      (err2, otps) => {
        if (err2) {
          logAuthDatabaseError('POST /api/auth/login/verify-otp OTP lookup', err2);
          return res.status(500).json({ error: 'Database error' });
        }
        if (otps.length === 0) {
          logActivity(user.id, 'otp_failed', 'Invalid or expired OTP during login');
          return res.status(400).json({ error: 'Invalid or expired OTP' });
        }

        // OTP is valid, delete it and issue token
        db.query('DELETE FROM login_otps WHERE user_id = ?', [user.id], (deleteError) => {
          if (deleteError) {
            logAuthDatabaseError('POST /api/auth/login/verify-otp OTP cleanup', deleteError);
          }
        });

        const token = jwt.sign({ id: user.id, is_admin: user.is_admin }, process.env.JWT_SECRET, {
          expiresIn: '7h'
        });

        logActivity(user.id, 'login', 'OTP verified. Login successful');
        return res.json({
          message: 'OTP verified. Login successful',
          token,
          user: {
            id: user.id,
            username: user.username,
            full_name: user.full_name,
            account_number: user.account_number,
            is_admin: user.is_admin
          }
        });
      }
    );
  });
});

// Forgot Password (OTP)
router.post('/forgot-password', (req, res) => {
  const { email } = req.body;
  if (!email) return res.status(400).json({ error: 'Email is required' });

  // Find user
  db.query('SELECT id, full_name FROM users WHERE email = ?', [email], (err, users) => {
    if (err) return res.status(500).json({ error: 'DB Error' });
    if (users.length === 0) return res.status(404).json({ error: 'User not found' });

    const user = users[0];

    // Generate 6-digit OTP
    const otp = Math.floor(100000 + Math.random() * 900000).toString();
    const expires = new Date(Date.now() + 15 * 60 * 1000); // 15 mins

    // Save OTP
    db.query(
      `INSERT INTO password_resets (user_id, otp, expires_at)
       VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE otp = ?, expires_at = ?`,
      [user.id, otp, expires, otp, expires],
      async (err2) => {
        if (err2) return res.status(500).json({ error: 'Failed to save OTP' });

        try {
          await sendPasswordResetOtpEmail(email, user.full_name, otp);
          res.json({ message: 'OTP sent to email' });
        } catch (e) {
          console.error('Email failed:', e.message);
          res.status(500).json({ error: 'Failed to send email' });
        }
      }
    );
  });
});

// Reset Password with OTP
router.post('/reset-password', async (req, res) => {
  const { email, otp, new_password } = req.body;

  if (!email || !otp || !new_password) {
    return res.status(400).json({ error: 'Email, OTP and new password are required' });
  }

  // Check OTP validity
  db.query(
    `SELECT pr.user_id 
     FROM password_resets pr
     JOIN users u ON pr.user_id = u.id
     WHERE u.email = ? AND pr.otp = ? AND pr.expires_at > NOW()`,
    [email, otp],
    async (err, results) => {
      if (err) return res.status(500).json({ error: 'DB Error' });
      if (results.length === 0) return res.status(400).json({ error: 'Invalid or expired OTP' });

      const userId = results[0].user_id;
      const hashedPassword = await bcrypt.hash(new_password, 10);

      // Update password
      db.query(
        'UPDATE users SET password = ? WHERE id = ?',
        [hashedPassword, userId],
        (err2) => {
          if (err2) return res.status(500).json({ error: 'Failed to reset password' });

          // Delete OTP after use
          db.query('DELETE FROM password_resets WHERE user_id = ?', [userId]);

          res.json({ message: 'Password has been reset successfully' });
        }
      );
    }
  );
});


module.exports = router;
