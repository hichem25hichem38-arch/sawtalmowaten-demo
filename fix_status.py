#!/usr/bin/env python3
import re

with open('C:\\Users\\sofyane\\Desktop\\sawtalmowaten-demo\\CitizenConnect\\assets\\js\\admin-complaints.js', 'r', encoding='utf8') as f:
    content = f.read()

# Read specific lines to understand the exact format
lines = content.split('\n')
for i, line in enumerate(lines[750:770], start=751):
    print(f'{i}: {repr(line)}')

# Try to find and replace the getStatusClass function
# Looking for the pattern after "case \" تم Holt\":"
pattern = r'case \" تم Holt \":\s*\n\s*return \"border-success text-success\";\s*\n\s*default:'
replacement = '''case " تم Holt ":
            return "border-success text-success";

        case "مقبول":
            return "border-primary text-primary";

        case "مرفوض":
            return "border-danger text-danger";

        default:
            return "";

    }'''

# Try simpler approach - just insert after the border-success line
if 'border-success text-success' in content:
    # Find the position and add the new cases
    new_content = content.replace(
        '        case " تم Holt ":\n            return "border-success text-success";',
        '''        case " تم Holt ":
            return "border-success text-success";

        case "مقبول":
            return "border-primary text-primary";

        case "مرفوض":
            return "border-danger text-danger";

        default:
            return "";

    }'''
    )
    print("Done with replace")
else:
    print("Pattern not found, trying alternative")
    # Just print what we have
    for i, line in enumerate(lines[754:765], start=755):
        print(f'{i}: {repr(line)}')