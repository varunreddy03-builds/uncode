// Starter projects offered by the dashboard. Keep in sync with TEMPLATES in web/app/lib.ts.
export const PROJECT_TEMPLATES: Record<string, { name: string; content: string }> = {
  c: { name: 'main.c', content: '#include <stdio.h>\n\nint main(void) {\n    printf("Hello World\\n");\n    return 0;\n}\n' },
  cpp: { name: 'main.cpp', content: '#include <iostream>\n\nint main() {\n    std::cout << "Hello World\\n";\n    return 0;\n}\n' },
  python: { name: 'main.py', content: 'print("Hello World")\n' },
  java: { name: 'Main.java', content: 'public class Main {\n    public static void main(String[] args) {\n        System.out.println("Hello World");\n    }\n}\n' },
  javascript: { name: 'main.js', content: 'console.log("Hello World");\n' },
};
