# GW from a browser terminal

A terminal in the page runs `samtools` (WebAssembly, via [biowasm](https://biowasm.com)).
A `gw` command opens the terminal's files in the [GW](https://github.com/kcleal/gw) genome
browser underneath, or in a new window. All in the browser: no upload, no GW server.

![The terminal above the GW window](screenshot.jpg)

```
samtools view -b -o sub.bam test.bam chr1:19000-27000
samtools index sub.bam
gw test.fa -b sub.bam -r chr1:19000-27000 --track demo_genes.gff3.gz --ideogram hg19.cytoBand.bed
gw -r chr1:21000-22000          # drive the GW that is already open
```

## Run

```sh
python3 -m http.server 8000
```

Open <http://localhost:8000>. Works as a GitHub Pages site as-is. Needs internet to fetch
samtools from the biowasm CDN.

## How it works

`gw` is handled by the page. It reads the named files and their indexes out of the terminal's
filesystem, writes them into GW's in-memory filesystem, and sends GW its usual commands
(`load genome`, `load`, `load track`, a region). GW is embedded with `createViewer` from
`gw/embed.js`.

## Limits

- Files are copied whole into memory: teaching-sized data only.
- Not a shell: `| head` and `> file` only.
- `gw` takes `-b`, `-r`, `--track`, `--ideogram`, `-v`, `--theme`, `-c`. Type `help` in the terminal.

## Contents

- `index.html`, `app.js`: terminal and `gw` command
- `viewer.html`: page for the new-window option
- `gw/`: GW browser build (from <https://kcleal.github.io/gw/app/>), MIT
- `data/`: the data of [GW's demo](https://kcleal.github.io/gw/app/demo.html): reads simulated on hg19 chr1:1-120,000
