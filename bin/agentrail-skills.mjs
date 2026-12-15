#!/usr/bin/env node
// Installs Agentrail's Agent Skills into the skills folders of the AI coding
// agents on this computer: interactive by default, or with flags for scripts
// and agents. Run it with `npx agentrail-skills@latest`.

import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import {
  detectHarnesses,
  FALLBACK_HARNESSES,
  HARNESSES,
  harnessById,
  skillsDir,
} from '../src/harnesses.mjs';
import { apply, findInstalled, findUnmanaged, plan, remove } from '../src/install.mjs';
import { pack } from '../src/pack.mjs';
import { loadSkills, PACKAGE_ROOT, summary } from '../src/skills.mjs';
import { createUi } from '../src/ui.mjs';

const REPOSITORY = 'agentrail-co/agentrail-skills';
const RELEASES = `https://github.com/${REPOSITORY}/releases/latest/download`;
const VERSION = JSON.parse(readFileSync(join(PACKAGE_ROOT, 'package.json'), 'utf8')).version;
// `@latest`, so npx fetches the newest release instead of reusing a cached one.
const RUN = 'npx agentrail-skills@latest';

const HELP = `agentrail-skills ${VERSION}: install Agentrail's Agent Skills for your AI coding agents

Usage
  ${RUN} [command] [options]

Commands
  install     Install skills (the default). Asks what to install unless --yes.
  list        Show the skills and where they are installed.
  update      Reinstall every installed copy at this version.
  uninstall   Remove copies this installer made.
  pack        Make a ZIP of a skill for Claude.ai or Claude Desktop.

Options
  --skill <names>    Skills, comma-separated, or "all". Default: recommended (install/pack) or all (list/update/uninstall).
  --agent <ids>      Agents, comma-separated, "detected" or "all". Default: detected (install) or all (list/update/uninstall).
                     ${HARNESSES.map((harness) => harness.id).join(', ')}
  --scope <scope>    "user" (every project) or "project" (this folder). Default: user (install) or both (list/update/uninstall).
  --project <dir>    The project folder for --scope project. Default: this folder.
  --out <dir>        Where pack writes the ZIP. Default: this folder.
  -y, --yes          Do not ask; use the options and defaults. (Use \`npx -y\` to also skip npm's download prompt.)
  --dry-run          Show what would change, and change nothing.
  -h, --help         Show this help.
  -v, --version      Show the version.

Exit codes
  0  Succeeded (or nothing to change)
  1  Partial or full install/update/uninstall/pack failure, or a changed/broken copy in list
  2  Invalid command, option, or missing --yes without a terminal

Examples
  ${RUN}
  npx -y agentrail-skills@latest install --skill all --agent detected --yes
  npx -y agentrail-skills@latest install --agent claude-code,codex --scope project --yes
  ${RUN} pack --skill agentrail-getting-started`;

function usageError(message) {
  process.stderr.write(`${message}\nRun with --help to see the options.\n`);
  process.exit(2);
}

function parse(argv) {
  try {
    return parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        skill: { type: 'string' },
        agent: { type: 'string' },
        scope: { type: 'string' },
        project: { type: 'string' },
        out: { type: 'string' },
        yes: { type: 'boolean', short: 'y' },
        'dry-run': { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
        version: { type: 'boolean', short: 'v' },
      },
    });
  } catch (error) {
    usageError(error.message);
  }
}

const list = (value) => (value ?? '').split(',').map((part) => part.trim()).filter(Boolean);
const tilde = (path, home) => (path.startsWith(home) ? `~${path.slice(home.length)}` : path);

function pickSkills(option, skills, { defaultAll = false } = {}) {
  if (option === undefined) {
    if (defaultAll) return skills;
    const recommended = skills.filter((skill) => skill.recommended);
    return recommended.length > 0 ? recommended : skills;
  }
  if (option === 'all') return skills;
  const names = list(option);
  if (names.length === 0) usageError(`--skill cannot be empty. Skills: ${skills.map((s) => s.name).join(', ')}`);
  return names.map((name) => {
    const skill = skills.find((candidate) => candidate.name === name);
    if (!skill) usageError(`No skill named "${name}". Skills: ${skills.map((s) => s.name).join(', ')}`);
    return skill;
  });
}

function pickHarnesses(option, detected, { defaultAll = false } = {}) {
  if (option === undefined) {
    if (defaultAll) return HARNESSES;
    return detected.length > 0 ? detected : FALLBACK_HARNESSES.map(harnessById);
  }
  if (option === 'detected') return detected.length > 0 ? detected : FALLBACK_HARNESSES.map(harnessById);
  if (option === 'all') return HARNESSES;
  const ids = list(option);
  if (ids.length === 0) usageError('--agent cannot be empty.');
  return ids.map((id) => harnessById(id) ?? usageError(`No agent named "${id}".`));
}

function validateScope(scope) {
  if (scope !== undefined && !['user', 'project'].includes(scope)) usageError('--scope is "user" or "project".');
  return scope;
}

async function install(args, context) {
  const { ui, home, skills } = context;
  const { say, style } = ui;
  const interactive = !args.yes && !args['dry-run'];
  // Without a terminal, asking would hang an agent or a script that never
  // answers. AGENTRAIL_SKILLS_PROMPTS=1 asks anyway, for answers piped in.
  if (interactive && !process.stdin.isTTY && process.env.AGENTRAIL_SKILLS_PROMPTS !== '1')
    usageError('No terminal to ask questions in. Add --yes to install with the options given, or run it in a terminal.');

  say('');
  say(style.bold(`  Agentrail skills  ${style.dim(`v${VERSION}`)}`));
  say('  Installs Agentrail skills for the AI coding agents on this computer.');
  say(style.dim('  Files are copied into each agent\'s skills folder. Nothing is sent anywhere.'));
  say('');

  // 1. Skills
  let chosenSkills = pickSkills(args.skill, skills);
  if (interactive && args.skill === undefined && skills.length > 1) {
    chosenSkills = await ui.chooseMany(
      'Which skills?',
      skills.map((skill) => ({
        label: `${skill.name}${skill.recommended ? style.green('  start here') : ''}`,
        hint: summary(skill.description),
        value: skill,
      })),
      chosenSkills,
    );
  } else {
    for (const skill of chosenSkills) say(`  Skill: ${style.bold(skill.name)}  ${style.dim(summary(skill.description))}`);
    say('');
  }

  // 2. Scope
  let scope = args.scope ?? 'user';
  if (!['user', 'project'].includes(scope)) usageError('--scope is "user" or "project".');
  const project = resolve(args.project ?? process.cwd());
  if (interactive && args.scope === undefined) {
    scope = await ui.choose('Install for every project, or only this one?', [
      { label: 'Every project', hint: 'your user folder; recommended', value: 'user' },
      { label: 'Only this project', hint: tilde(project, home), value: 'project' },
    ]);
    say('');
  }

  // 3. Agents
  const detected = detectHarnesses({ home });
  const fellBack = (args.agent === undefined || args.agent === 'detected') && detected.length === 0;
  let harnesses = pickHarnesses(args.agent, detected);
  if (interactive && args.agent === undefined) {
    say(
      detected.length > 0
        ? `  Found on this computer: ${detected.map((harness) => harness.name).join(', ')}`
        : style.yellow('  No AI coding agents found on this computer. Choose the ones you use.'),
    );
    harnesses = await ui.chooseMany(
      'Which agents should get the skills?',
      HARNESSES.map((harness) => ({
        label: harness.name,
        hint: tilde(skillsDir(harness, { scope, home, project }), home),
        value: harness,
      })),
      harnesses,
    );
    say('');
  } else if (fellBack) {
    say(style.dim(`  No AI coding agents detected on this computer; falling back to ${harnesses.map((h) => h.name).join(' and ')}.`));
    say('');
  }

  // 4. Plan
  const targets = plan({ skills: chosenSkills, harnesses, scope, home, project });
  say(style.bold('  This will install:'));
  for (const target of targets) {
    const note =
      target.status === 'update' ? style.dim(' (replaces the copy installed before)') :
      target.status === 'foreign' ? style.yellow(' (skipped: a folder with this name exists that this installer did not make)') : '';
    say(`    ${target.skill.name} → ${tilde(target.dir, home)}${note}`);
    say(style.dim(`      read by ${target.harnesses.join(', ')}`));
  }
  say('');
  if (args['dry-run']) {
    say(style.dim('  Dry run: nothing was changed.'));
    return 0;
  }
  if (interactive && !(await ui.confirm('Install now?'))) {
    say('  Nothing was installed.');
    return 0;
  }

  // 5. Install and check every copy
  const results = targets.map((target) => apply(target, { packageVersion: VERSION }));
  say('');
  for (const result of results) {
    if (result.ok) say(`  ${style.green('✔')} ${tilde(result.dir, home)}  ${style.dim(`${result.files} files checked`)}`);
    else say(`  ${style.red('✘')} ${tilde(result.dir, home)}  ${result.problem}`);
  }
  const failed = results.filter((result) => !result.ok);
  say('');
  if (failed.length === results.length) {
    say(style.red('  Nothing was installed. See the reasons above.'));
    return 1;
  }

  // 6. What to do next
  const succeeded = results.filter((result) => result.ok);
  const succeededSkills = chosenSkills.filter((skill) => succeeded.some((r) => r.skill.name === skill.name));
  say(style.green(style.bold(`  Installed. ${failed.length > 0 ? 'Some copies were skipped; see above.' : 'Every copy was checked.'}`)));
  say('');
  say(style.bold('  Next, in your project:'));
  for (const skill of succeededSkills) {
    const skillHarnesses = new Set(succeeded.filter((r) => r.skill.name === skill.name).flatMap((r) => r.harnesses));
    if (succeededSkills.length > 1) say(`  ${style.bold(skill.name)}:`);
    for (const harness of harnesses.filter((h) => skillHarnesses.has(h.name)))
      say(`    • ${harness.name}: ${harness.start.replaceAll('{skill}', skill.name).replaceAll('{prompt}', skill.prompt)}`);
  }
  say('');
  const zipLinks = succeededSkills.map((skill) => style.cyan(`${RELEASES}/${skill.name}.zip`)).join(' or ');
  say(`  Using Claude.ai or Claude Desktop? Download ${zipLinks}`);
  say('  and upload it under Customize › Skills (code execution must be on).');
  say(style.dim(`  Update later with: ${RUN} update`));
  say('');
  return failed.length > 0 ? 1 : 0;
}

function filterContext(args, { home, skills }) {
  const scope = validateScope(args.scope);
  const chosenSkills = pickSkills(args.skill, skills, { defaultAll: true });
  const detected = detectHarnesses({ home });
  const harnesses = pickHarnesses(args.agent, detected, { defaultAll: true });
  return { scope, chosenSkills, harnesses };
}

function showList({ ui, home, skills }, project, args) {
  const { say, style } = ui;
  const { scope, chosenSkills, harnesses } = filterContext(args, { home, skills });
  say(style.bold('Skills in this package'));
  for (const skill of chosenSkills)
    say(`  ${skill.name} ${style.dim(`v${skill.version}`)}${skill.recommended ? style.green('  start here') : ''}\n    ${summary(skill.description, 200)}`);
  say('');
  const query = { home, project, skillNames: chosenSkills.map((s) => s.name), scope, harnesses };
  const installed = findInstalled(query);
  const unmanaged = findUnmanaged(query);
  if (installed.length === 0 && unmanaged.length === 0) {
    say('Not installed anywhere in the checked locations yet. Run the installer without a command to install.');
    return 0;
  }
  if (installed.length > 0) {
    say(style.bold('Installed (managed by agentrail-skills)'));
    for (const copy of installed) {
      const state = copy.ok ? style.green('ok') : style.red(copy.problem);
      say(`  ${copy.name} v${copy.version} → ${tilde(copy.dir, home)}  ${state}`);
      say(style.dim(`    read by ${copy.harnesses.join(', ')}`));
    }
  }
  if (unmanaged.length > 0) {
    if (installed.length > 0) say('');
    say(style.bold('Installed by another tool or by hand'));
    for (const copy of unmanaged) {
      say(`  ${copy.name} → ${tilde(copy.dir, home)}  ${style.yellow('unmanaged (left alone by update/uninstall)')}`);
      say(style.dim(`    read by ${copy.harnesses.join(', ')}`));
    }
  }
  return installed.every((copy) => copy.ok) ? 0 : 1;
}

function update({ ui, home, skills }, project, args) {
  const { say, style } = ui;
  const { scope, chosenSkills, harnesses } = filterContext(args, { home, skills });
  const installed = findInstalled({ home, project, skillNames: chosenSkills.map((s) => s.name), scope, harnesses });
  if (installed.length === 0) {
    say('Nothing to update: no matching copies made by this installer were found.');
    return 0;
  }
  let failed = 0;
  for (const copy of installed) {
    const skill = skills.find((candidate) => candidate.name === copy.name);
    if (args['dry-run']) {
      say(`  would update ${tilde(copy.dir, home)} from v${copy.version} to v${skill.version}`);
      continue;
    }
    const result = apply({ skill, dir: copy.dir, harnesses: copy.harnesses, status: 'update' }, { packageVersion: VERSION });
    if (result.ok) say(`  ${style.green('✔')} ${tilde(copy.dir, home)}  v${copy.version} → v${skill.version}`);
    else {
      failed += 1;
      say(`  ${style.red('✘')} ${tilde(copy.dir, home)}  ${result.problem}`);
    }
  }
  return failed > 0 ? 1 : 0;
}

async function uninstall({ ui, home, skills }, project, args) {
  const { say, style } = ui;
  const { scope, chosenSkills, harnesses } = filterContext(args, { home, skills });
  const installed = findInstalled({ home, project, skillNames: chosenSkills.map((s) => s.name), scope, harnesses });
  if (installed.length === 0) {
    say('Nothing to remove: no matching copies made by this installer were found.');
    return 0;
  }
  say(style.bold('This removes:'));
  for (const copy of installed) say(`  ${tilde(copy.dir, home)}`);
  if (args['dry-run']) return 0;
  if (!args.yes) {
    if (!process.stdin.isTTY && process.env.AGENTRAIL_SKILLS_PROMPTS !== '1') usageError('Add --yes to remove without asking.');
    if (!(await ui.confirm('Remove these?', false))) return 0;
  }
  let failed = 0;
  for (const copy of installed) {
    const result = remove(copy.dir, copy.name);
    if (result.ok) say(`  ${style.green('✔')} removed ${tilde(copy.dir, home)}`);
    else {
      failed += 1;
      say(`  ${style.red('✘')} ${result.problem}`);
    }
  }
  return failed > 0 ? 1 : 0;
}

function packCommand({ ui, skills }, args) {
  const chosen = pickSkills(args.skill, skills);
  const outDir = resolve(args.out ?? process.cwd());
  let failed = 0;
  for (const skill of chosen) {
    if (args['dry-run']) {
      ui.say(`  would pack ${skill.name} → ${resolve(outDir, `${skill.name}.zip`)}`);
      continue;
    }
    const result = pack(skill, outDir);
    if (result.ok) ui.say(`  ${ui.style.green('✔')} ${result.path}\n    Upload it in Claude.ai or Claude Desktop under Customize › Skills.`);
    else {
      failed += 1;
      ui.say(`  ${ui.style.red('✘')} ${skill.name}: ${result.problem}. Download it instead: ${RELEASES}/${skill.name}.zip`);
    }
  }
  return failed > 0 ? 1 : 0;
}

async function main() {
  const { values: args, positionals } = parse(process.argv.slice(2));
  if (args.help) return void process.stdout.write(`${HELP}\n`);
  if (args.version) return void process.stdout.write(`${VERSION}\n`);
  const command = positionals[0] ?? 'install';
  if (positionals.length > 1) usageError(`Unexpected "${positionals.slice(1).join(' ')}".`);

  const ui = createUi();
  const context = { ui, home: homedir(), skills: loadSkills() };
  const project = resolve(args.project ?? process.cwd());
  try {
    switch (command) {
      case 'install':
        return await install(args, context);
      case 'list':
        return showList(context, project, args);
      case 'update':
        return update(context, project, args);
      case 'uninstall':
        return await uninstall(context, project, args);
      case 'pack':
        return packCommand(context, args);
      default:
        usageError(`No command "${command}".`);
    }
  } finally {
    ui.close();
  }
}

main().then(
  (code) => {
    process.exitCode = code ?? 0;
  },
  (error) => {
    process.stderr.write(`agentrail-skills failed: ${error.message}\n`);
    process.exitCode = 1;
  },
);
