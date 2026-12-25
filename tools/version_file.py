"""version.json for a release, read by the update window: version_file.py <version> <notes.md> <out>"""
import json, sys
version, notes, out = sys.argv[1:]
json.dump({'tag_name': 'v' + version, 'body': open(notes).read()}, open(out, 'w'), ensure_ascii=False)
