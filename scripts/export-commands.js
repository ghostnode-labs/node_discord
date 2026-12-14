'use strict';

const fs = require('node:fs');
const path = require('node:path');

// Nur die festen Definitionen laden, ohne Gateway oder Daten eines Servers.
process.env.BOT_NO_AUTOSTART = '1';
const docs = path.join(__dirname, '..', 'docs');
fs.mkdirSync(docs, { recursive: true });
process.env.BOT_DATA = docs; // Store legt beim Laden sein Verzeichnis an.
const { COMMANDS, A } = require('../bot');

const excluded = new Set(A.COMMANDS.map(c => c.name));
const commands = COMMANDS
    .filter(c => !excluded.has(c.name) && !c.nsfw && !/🔞|18\s*\+|nsfw|adult/i.test(JSON.stringify(c)))
    .map(({ name, description, options = [] }) => ({ name, description, options }));

fs.writeFileSync(path.join(docs, 'commands.json'), JSON.stringify(commands, null, 2) + '\n');
