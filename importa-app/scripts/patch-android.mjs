// Ajustes no projeto Android gerado pelo Capacitor (roda no GitHub, depois de "cap add android").
import { readFileSync, writeFileSync, readdirSync, statSync, mkdirSync, copyFileSync, rmSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";

const build = Number(process.env.BUILD_NUMBER) || 1;

// Versão: cada build do GitHub vira uma versão maior, para o Android aceitar a atualização.
const gradle = "android/app/build.gradle";
let g = readFileSync(gradle, "utf8");
g = g.replace(/versionCode\s+\d+/, `versionCode ${build}`).replace(/versionName\s+"[^"]*"/, `versionName "1.${build}"`);
writeFileSync(gradle, g);

function find(dir, name) {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) { const r = find(p, name); if (r) return r; }
    else if (f === name) return p;
  }
  return null;
}
const main = find("android/app/src/main/java", "MainActivity.java");
if (!main) throw new Error("MainActivity.java não encontrado");
const pkg = /package\s+([\w.]+);/.exec(readFileSync(main, "utf8"))[1];

// Motor de cópia nativo + serviço em primeiro plano + plugin (a cópia continua com o app fechado).
const javaDir = dirname(main);
const sources = readdirSync("android-src").filter((f) => f.endsWith(".java"));
for (const f of sources) writeFileSync(join(javaDir, f), readFileSync(join("android-src", f), "utf8").replace("package __PKG__;", `package ${pkg};`));
console.log(`Código nativo copiado: ${sources.join(", ")}`);

writeFileSync(main, `package ${pkg};

import android.os.Bundle;
import android.view.WindowManager;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(ImportaPlugin.class);
        super.onCreate(savedInstanceState);
        // Tela acesa com o app aberto na frente (a cópia não depende disso: roda no serviço).
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
    }
}
`);

// Permissões e o serviço em primeiro plano.
const manifestPath = "android/app/src/main/AndroidManifest.xml";
let mf = readFileSync(manifestPath, "utf8");
const perms = ["android.permission.FOREGROUND_SERVICE", "android.permission.FOREGROUND_SERVICE_DATA_SYNC", "android.permission.FOREGROUND_SERVICE_SPECIAL_USE",
  "android.permission.POST_NOTIFICATIONS", "android.permission.WAKE_LOCK", "android.permission.ACCESS_WIFI_STATE", "android.permission.ACCESS_NETWORK_STATE",
  "android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS", "android.permission.RECEIVE_BOOT_COMPLETED"].filter((p) => !mf.includes(`"${p}"`)).map((p) => `    <uses-permission android:name="${p}" />`).join("\n");
if (perms) mf = mf.replace(/<\/manifest>\s*$/, `${perms}\n</manifest>\n`);
if (!mf.includes(".ImportaService")) {
  mf = mf.replace("</application>", `        <service android:name=".ImportaService" android:exported="false" android:stopWithTask="false" android:foregroundServiceType="dataSync|specialUse">
            <property android:name="android.app.PROPERTY_SPECIAL_USE_FGS_SUBTYPE" android:value="Cópia de capítulos para o site, pedida pelo usuário, com notificação e botão Parar." />
        </service>
        <receiver android:name=".ImportaBoot" android:exported="true">
            <intent-filter>
                <action android:name="android.intent.action.BOOT_COMPLETED" />
                <action android:name="android.intent.action.MY_PACKAGE_REPLACED" />
            </intent-filter>
        </receiver>\n    </application>`);
}
writeFileSync(manifestPath, mf);
if (!mf.includes(".ImportaService") || !mf.includes("FOREGROUND_SERVICE_SPECIAL_USE")) throw new Error("Manifesto sem o serviço");

// Ícone próprio (livro aberto com seta, degradê verde-água → roxo), em vetor: fica nítido em qualquer tela.
const resDir = "android/app/src/main/res";
mkdirSync(join(resDir, "drawable"), { recursive: true });
copyFileSync("res/bai_bg.xml", join(resDir, "drawable/bai_bg.xml"));
copyFileSync("res/bai_fg.xml", join(resDir, "drawable/bai_fg.xml"));
const anydpi = join(resDir, "mipmap-anydpi-v26");
mkdirSync(anydpi, { recursive: true });
copyFileSync("res/ic_launcher.xml", join(anydpi, "ic_launcher.xml"));
copyFileSync("res/ic_launcher.xml", join(anydpi, "ic_launcher_round.xml"));
// Os PNGs do ícone padrão do Capacitor saem (o Android 8+ usa o vetor acima; o app pede Android 7+).
for (const d of readdirSync(resDir)) {
  if (!d.startsWith("mipmap-") || d === "mipmap-anydpi-v26") continue;
  for (const f of ["ic_launcher_foreground.png"]) { const p = join(resDir, d, f); if (existsSync(p)) rmSync(p); }
}

// Cor de fundo da tela de abertura igual à do app.
const colors = join(resDir, "values/ic_launcher_background.xml");
if (existsSync(colors)) writeFileSync(colors, `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">#0B0F1A</color>\n</resources>\n`);

console.log(`Projeto ajustado: ${pkg}, versão 1.${build}`);
