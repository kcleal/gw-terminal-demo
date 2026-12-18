// A small terminal whose `gw` command opens files from the terminal's filesystem
// in the GW browser build, shown in a canvas underneath it.
//
//   terminal filesystem (biowasm / Aioli worker)
//        |  gw test.fa -b sub.bam -r chr1:19000-27000
//        v
//   read the named files (and their indexes) as bytes
//        v
//   write them into GW's own in-memory filesystem, then send GW commands
import {createViewer} from './gw/embed.js';

const TOOLS = ['samtools/1.17'];
// The data of GW's own demo (kcleal.github.io/gw/app/demo.html)
const DATA = ['test.fa', 'test.fa.fai', 'test.bam', 'test.bam.bai', 'demo_genes.gff3.gz', 'demo_genes.gff3.gz.tbi',
    'demo_rmsk.bed.gz', 'demo_rmsk.bed.gz.tbi', 'hg19.cytoBand.bed', 'demo_variants.vcf'];
const CWD = '/shared/data';
const MAX_LINES = 400;

const out = document.querySelector('#out'), input = document.querySelector('#in');
let CLI, viewer, popup, launches = 0;

function print(text, cls) {
    if (text === undefined || text === '') return;
    const el = document.createElement('div');
    if (cls) el.className = cls;
    el.textContent = text;
    out.append(el);
    out.scrollTop = out.scrollHeight;
    return el;
}
function suggest(command) {
    const el = print(command, 'try');
    el.title = 'Click to run';
    el.onclick = () => { if (!input.disabled) run(command); };
}
function clip(text) {
    const lines = text.replace(/\n$/, '').split('\n');
    if (lines.length <= MAX_LINES) return lines.join('\n');
    return lines.slice(0, MAX_LINES).join('\n') + `\n… ${lines.length - MAX_LINES} more lines not shown (pipe to head, or write a file with -o)`;
}

// ---- terminal filesystem helpers -------------------------------------------------------
const abs = path => path.startsWith('/') ? path : CWD + '/' + path;
async function exists(path) {
    try { await CLI.fs.stat(abs(path)); return true; } catch { return false; }
}
async function listing() {
    return (await CLI.fs.readdir(CWD)).filter(name => name !== '.' && name !== '..').sort();
}
async function readBytes(path) { return CLI.fs.readFile(abs(path)); }

// ---- commands ------------------------------------------------------------------------
const HELP = `Commands
  samtools …            any samtools command, e.g. samtools view -H test.bam
  gw REF [options]      open files in the GW window
       -b, --bam FILE     alignments (needs a .bai or .csi index); repeat for more
       -r, --region R     e.g. chr1:19000-27000
       --track FILE       annotation track (gff3/bed/vcf, .gz needs a .tbi); repeat for more
       --ideogram FILE    chromosome bands (cytoband .bed)
       -v, --variants F   VCF/BED opened in the Variants table
       --theme NAME       dark, igv, slate, tide, frost, okabe, okabe-light
       -c, --command CMD  a GW command to run after loading, e.g. -c "filter mapq > 20"
  gw -c CMD             send a command to the GW window that is already open
  ls, cat FILE, head [-n N] FILE, rm FILE, clear, help
  Also:  CMD | head [-n N]   and   CMD > FILE   (text output only; for BAM use -o)`;

function tokenize(line) {
    const tokens = [];
    line.replace(/"([^"]*)"|'([^']*)'|(\S+)/g, (_, a, b, c) => { tokens.push(a ?? b ?? c); });
    return tokens;
}

const indexNames = name => /\.(fa|fasta)$/i.test(name) ? [name + '.fai']
    : /\.(bam|cram)$/i.test(name) ? [name + '.bai', name + '.csi', name.replace(/\.bam$/i, '.bai'), name + '.crai']
    : /\.gz$/i.test(name) ? [name + '.tbi', name + '.csi'] : [];

// Check a file and find its index in the terminal, before GW is started.
async function locate(name, needIndex) {
    if (!await exists(name)) throw new Error(`gw: ${name}: no such file`);
    for (const index of indexNames(name)) if (await exists(index)) return {name, index};
    if (needIndex) throw new Error(`gw: ${name} has no index — ${needIndex}`);
    return {name};
}
// Copy a located file and its index from the terminal into GW. Returns the GW path.
async function sendToGW(FS, dir, {name, index}) {
    const base = name.split('/').pop();
    FS.writeFile(`${dir}/${base}`, await readBytes(name));
    // HTSlib looks for reads.bam.bai, so reads.bai is renamed on the way in.
    if (index) FS.writeFile(`${dir}/${base}${index.slice(index.lastIndexOf('.'))}`, await readBytes(index));
    return `${dir}/${base}`;
}

// Synchronous up to the first await, so a new viewer can be assigned straight after the call.
function closeViewer() {
    const oldViewer = viewer, oldPopup = popup;
    viewer = popup = null;
    if (oldPopup) { if (!oldPopup.closed) oldPopup.close(); return Promise.resolve(); }
    return oldViewer ? oldViewer.destroy() : Promise.resolve();
}

async function gw(args) {
    const opt = {bams: [], tracks: [], variants: [], commands: []};
    for (let i = 0; i < args.length; i++) {
        const a = args[i], value = () => {
            if (i + 1 >= args.length) throw new Error(`gw: ${a} needs a value`);
            return args[++i];
        };
        if (a === '-b' || a === '--bam') opt.bams.push(value());
        else if (a === '-r' || a === '--region') opt.region = value();
        else if (a === '--track') opt.tracks.push(value());
        else if (a === '--ideogram') opt.ideogram = value();
        else if (a === '-v' || a === '--variants') opt.variants.push(value());
        else if (a === '--theme') opt.theme = value();
        else if (a === '-c' || a === '--command') opt.commands.push(value());
        else if (a === '-h' || a === '--help') return HELP;
        else if (a.startsWith('-')) throw new Error(`gw: option ${a} is not supported in this demo (see help)`);
        else if (!opt.ref) opt.ref = a;
        else throw new Error(`gw: unexpected argument ${a}`);
    }
    const filesGiven = opt.ref || opt.bams.length || opt.tracks.length || opt.variants.length || opt.ideogram;
    if (!filesGiven) {
        // Drive the window that is already open.
        if (popup?.closed) { popup = null; viewer = null; }
        if (!viewer) throw new Error('gw: no GW window is open — start one with: gw test.fa -b test.bam -r chr1:19000-27000');
        if (opt.theme) await viewer.command('theme ' + opt.theme);
        if (opt.region) await viewer.navigate(opt.region);
        for (const c of opt.commands) await viewer.command(c);
        return;
    }
    if (!opt.ref) throw new Error('gw: give a reference first, e.g. gw test.fa -b test.bam');

    // Each launch is a fresh GW, like starting the program again.
    const closing = closeViewer();
    const inWindow = document.querySelector('#newwin').checked;
    // A new window has to be opened straight away, while the Enter key press still counts as the
    // user's action; browsers block one opened later.
    if (inWindow) {
        popup = window.open('./viewer.html', '_blank', 'popup,width=1100,height=750');
        if (!popup) throw new Error('gw: the browser blocked the new window — allow pop-ups for this site, or untick "new window"');
    }
    let ref, ideogram; const bams = [], tracks = [], variants = [];
    try {
        ref = await locate(opt.ref, `run: samtools faidx ${opt.ref}`);
        for (const bam of opt.bams) bams.push(await locate(bam, `run: samtools index ${bam}`));
        for (const track of opt.tracks) tracks.push(await locate(track, /\.gz$/i.test(track) && 'a .tbi index is needed'));
        for (const file of opt.variants) variants.push(await locate(file, /\.gz$/i.test(file) && 'a .tbi index is needed'));
        if (opt.ideogram) ideogram = await locate(opt.ideogram);
    } catch (error) {
        closeViewer();
        document.querySelector('#empty').style.display = '';
        throw error;
    }
    document.querySelector('#empty').style.display = inWindow ? '' : 'none';
    if (inWindow) {
        print('starting GW in a new window…', 'note');
        const opened = popup;
        viewer = await new Promise((resolve, reject) => {
            const timer = setInterval(() => {
                if (opened.closed) { clearInterval(timer); reject(new Error('gw: the window was closed')); }
                else if (opened.gwViewer) { clearInterval(timer); resolve(opened.gwViewer); }
            }, 50);
        });
    } else {
        await closing;
        viewer = createViewer(document.querySelector('#viewer'), {blank: true, onError: e => print('gw: ' + e.message, 'err')});
        print('starting GW…', 'note');
    }
    await viewer.ready;
    // The viewer page is on this site, so its filesystem can be written to directly.
    const FS = viewer.element.contentWindow.FS;
    const dir = '/term/' + (++launches);
    FS.mkdirTree(dir);

    await viewer.command('load genome ' + await sendToGW(FS, dir, ref));
    for (const bam of bams) await viewer.command('load ' + await sendToGW(FS, dir, bam));
    for (const track of tracks) await viewer.command('load track ' + await sendToGW(FS, dir, track));
    if (ideogram) await viewer.command('ideogram ' + await sendToGW(FS, dir, ideogram));
    for (const file of variants) await viewer.command('load ' + await sendToGW(FS, dir, file));
    if (opt.theme) await viewer.command('theme ' + opt.theme);
    if (opt.region) await viewer.navigate(opt.region);
    for (const c of opt.commands) await viewer.command(c);
    return `opened ${[opt.ref, ...opt.bams, ...opt.tracks, ...opt.variants].join(', ')}${opt.region ? ' at ' + opt.region : ''}`;
}

function head(text, args) {
    let n = 10;
    const i = args.indexOf('-n');
    if (i >= 0) n = parseInt(args[i + 1], 10) || 10;
    return text.split('\n').slice(0, n).join('\n');
}

async function execute(tokens) {
    const [name, ...args] = tokens;
    switch (name) {
        case 'help': return HELP;
        case 'clear': out.replaceChildren(); return;
        case 'pwd': return CWD;
        case 'ls': return (await listing()).join('\n');
        case 'cat':
        case 'head': {
            const file = args.filter((a, i) => !a.startsWith('-') && args[i - 1] !== '-n')[0];
            if (!file) throw new Error(`${name}: give a file`);
            if (!await exists(file)) throw new Error(`${name}: ${file}: no such file`);
            if (/\.(bam|cram|bai|csi|tbi|gz|bcf)$/i.test(file)) throw new Error(`${name}: ${file} is binary — try: samtools view ${file} | head`);
            const text = new TextDecoder().decode(await readBytes(file));
            return name === 'head' ? head(text, args) : text;
        }
        case 'rm':
            for (const file of args) {
                if (!await exists(file)) throw new Error(`rm: ${file}: no such file`);
                await CLI.fs.unlink(abs(file));
            }
            return;
        case 'gw': return gw(args);
        case 'samtools': return CLI.exec('samtools', args);
        default: throw new Error(`${name}: command not found (try: help)`);
    }
}

async function run(line) {
    line = line.trim();
    if (!line) return;
    print(line, 'cmd');
    history.push(line); cursor = history.length;
    input.value = ''; input.disabled = true;
    try {
        let tokens = tokenize(line), target, pipe;
        const gt = tokens.indexOf('>');
        if (gt >= 0) { target = tokens[gt + 1]; tokens = tokens.slice(0, gt); if (!target) throw new Error('> needs a file name'); }
        const bar = tokens.indexOf('|');
        if (bar >= 0) {
            pipe = tokens.slice(bar + 1); tokens = tokens.slice(0, bar);
            if (pipe[0] !== 'head') throw new Error('only "| head" is supported in this demo');
        }
        let result = await execute(tokens);
        if (typeof result === 'string') {
            if (pipe) result = head(result, pipe.slice(1));
            if (target) await CLI.fs.writeFile(abs(target), result.endsWith('\n') ? result : result + '\n');
            else print(clip(result));
        }
    } catch (error) {
        print(String(error.message || error), 'err');
    }
    input.disabled = false; input.focus();
}

// ---- input: history and file-name completion ---------------------------------------------
const history = []; let cursor = 0;
input.addEventListener('keydown', async event => {
    if (event.key === 'Enter') run(input.value);
    else if (event.key === 'ArrowUp') { if (cursor > 0) input.value = history[--cursor]; event.preventDefault(); }
    else if (event.key === 'ArrowDown') { input.value = cursor < history.length - 1 ? history[++cursor] : (cursor = history.length, ''); event.preventDefault(); }
    else if (event.key === 'Tab') {
        event.preventDefault();
        const start = input.value.lastIndexOf(' ') + 1, stem = input.value.slice(start);
        const matches = (await listing()).filter(name => name.startsWith(stem));
        if (!matches.length) return;
        let common = matches[0];
        for (const m of matches) while (!m.startsWith(common)) common = common.slice(0, -1);
        input.value = input.value.slice(0, start) + common + (matches.length === 1 ? ' ' : '');
        if (matches.length > 1) print(matches.join('  '), 'note');
    } else if (event.key === 'l' && event.ctrlKey) { out.replaceChildren(); event.preventDefault(); }
});
document.querySelector('#term').addEventListener('click', () => { if (!getSelection().toString()) input.focus(); });

// ---- start ---------------------------------------------------------------------------------
(async () => {
    print('Loading samtools and test data…', 'note');
    try {
        const files = await Promise.all(DATA.map(async name => {
            const response = await fetch('./data/' + name);
            if (!response.ok) throw new Error(`could not fetch data/${name}`);
            return new File([await response.blob()], name);
        }));
        CLI = await new Aioli(TOOLS);
        await CLI.mount(files);
    } catch (error) {
        print('Could not start: ' + (error.message || error), 'err');
        return;
    }
    out.replaceChildren();
    print('Reads simulated on hg19 chr1:1-120,000. Type help for commands, or click a line to run it:', 'note');
    suggest('ls');
    suggest('samtools view -H test.bam | head -n 3');
    suggest('samtools view -b -o sub.bam test.bam chr1:19000-27000');
    suggest('samtools index sub.bam');
    suggest('gw test.fa -b sub.bam -r chr1:19000-27000 --track demo_genes.gff3.gz --track demo_rmsk.bed.gz --ideogram hg19.cytoBand.bed');
    suggest('gw -r chr1:21000-22000');
    print(' ');
    input.disabled = false; input.placeholder = ''; input.focus();
})();
