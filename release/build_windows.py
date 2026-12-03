"""Build the offline Windows x64 installer using the Windows .NET Framework compiler."""
import argparse
import hashlib
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
from urllib.request import urlopen
from zipfile import ZIP_DEFLATED, ZipFile


REPO = Path(__file__).resolve().parents[1]
SETUP = 'Claude-Write-Fold-Setup-Windows-x64.exe'
PYTHON = 'https://www.python.org/ftp/python/3.14.10/python-3.14.10-embed-amd64.zip'
PYTHON_SHA256 = '90905e64a840557d8c1bc4f5b74db3d7ee85e3ffb217611cac1c7813acea4159'
NODE = 'https://nodejs.org/dist/v24.23.0/node-v24.23.0-win-x64.zip'
NODE_SHA256 = '7f8cb5585b380e593928948c25f94dedea987f5f5a8d51fbbf3b2a1511cc8772'


def verify(path, expected):
    if hashlib.sha256(path.read_bytes()).hexdigest() != expected:
        raise ValueError(f'SHA-256 mismatch: {path}')


def distribution(url, expected, cache):
    path = cache / url.rsplit('/', 1)[1]
    if path.exists():
        verify(path, expected)
        return path
    with tempfile.TemporaryDirectory(dir=cache) as staging:
        download = Path(staging) / path.name
        print(f'Downloading {url}', flush=True)
        with urlopen(url, timeout=120) as response, download.open('wb') as output:
            shutil.copyfileobj(response, output)
        verify(download, expected)
        download.replace(path)
    return path


def write_payload(path, python, node):
    with ZipFile(path, 'w', compression=ZIP_DEFLATED, compresslevel=6) as payload:
        for name in ('inject.py', 'adapter.mjs', 'vendor/acorn.mjs', 'vendor/ACORN-LICENSE'):
            payload.write(REPO / name, name)
        with ZipFile(python) as embedded:
            for item in embedded.infolist():
                if not item.is_dir():
                    payload.writestr('runtime/python/' + item.filename, embedded.read(item))
        with ZipFile(node) as embedded:
            for name in ('node.exe', 'LICENSE'):
                payload.writestr('runtime/node/' + name, embedded.read(node.stem + '/' + name))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=REPO / 'dist')
    parser.add_argument('--cache', type=Path, default=REPO / 'dist' / 'downloads')
    args = parser.parse_args()
    compiler = Path(os.environ['WINDIR']) / 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
    output = args.output.resolve()
    output.mkdir(parents=True, exist_ok=True)
    args.cache.mkdir(parents=True, exist_ok=True)
    python = distribution(PYTHON, PYTHON_SHA256, args.cache)
    node = distribution(NODE, NODE_SHA256, args.cache)
    with tempfile.TemporaryDirectory(dir=output) as work:
        payload = Path(work) / 'payload.zip'
        write_payload(payload, python, node)
        subprocess.run([str(compiler), '/nologo', '/optimize+', '/target:exe', '/platform:x64',
                        '/reference:System.IO.Compression.dll', '/reference:System.IO.Compression.FileSystem.dll',
                        '/resource:payload.zip,payload.zip', '/out:' + SETUP, str(REPO / 'release/Setup.cs')],
                       cwd=work, check=True)
        (Path(work) / SETUP).replace(output / SETUP)
    print(output / SETUP)


if __name__ == '__main__':
    main()
