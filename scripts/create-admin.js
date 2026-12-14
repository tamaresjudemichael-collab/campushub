const readline = require('readline/promises');
const { stdin, stdout } = require('process');
const { emitKeypressEvents } = require('readline');
const bcrypt = require('bcryptjs');
const { pool } = require('../db');

function askHidden(question) {
  if (!stdin.isTTY || typeof stdin.setRawMode !== 'function') {
    return Promise.reject(new Error('Run this command in a terminal so the password can be hidden.'));
  }

  return new Promise((resolve, reject) => {
    let value = '';
    emitKeypressEvents(stdin);
    stdin.setRawMode(true);
    stdin.resume();
    stdout.write(question);

    function finish(error) {
      stdin.removeListener('keypress', onKeypress);
      stdin.setRawMode(false);
      stdin.pause();
      stdout.write('\n');
      if (error) reject(error);
      else resolve(value);
    }

    function onKeypress(character, key = {}) {
      if (key.ctrl && key.name === 'c') return finish(new Error('Administrator setup cancelled.'));
      if (key.name === 'return') return finish();
      if (key.name === 'backspace') {
        value = value.slice(0, -1);
        stdout.write('\b \b');
      } else if (!key.ctrl && !key.meta && character) {
        value += character;
        stdout.write('*');
      }
    }

    stdin.on('keypress', onKeypress);
  });
}

async function main() {
  const prompt = readline.createInterface({ input: stdin, output: stdout });

  try {
    const [admins] = await pool.execute('SELECT COUNT(*) AS adminCount FROM users WHERE role = ?', ['admin']);
    if (admins[0].adminCount > 0) {
      console.log('An administrator account already exists. No account was created.');
      return;
    }

    const fullName = (await prompt.question('Administrator name: ')).trim();
    const email = (await prompt.question('Administrator email: ')).trim().toLowerCase();
    prompt.close();
    const password = await askHidden('Password (at least 10 characters): ');
    const confirmation = await askHidden('Confirm password: ');

    if (!fullName || fullName.length > 120) {
      throw new Error('Enter a name between 1 and 120 characters.');
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
      throw new Error('Enter a valid email address.');
    }
    if (password.length < 10 || Buffer.byteLength(password, 'utf8') > 72) {
      throw new Error('Password must be 10–72 bytes long.');
    }
    if (password !== confirmation) {
      throw new Error('Passwords do not match.');
    }

    const passwordHash = await bcrypt.hash(password, 12);
    await pool.execute(
      'INSERT INTO users (full_name, email, password_hash, role) VALUES (?, ?, ?, ?)',
      [fullName, email, passwordHash, 'admin']
    );
    console.log('Administrator account created. You can now sign in at http://localhost:3000/login.html.');
  } catch (error) {
    console.error(`Could not create administrator: ${error.message}`);
    process.exitCode = 1;
  } finally {
    prompt.close();
    await pool.end();
  }
}

main();
