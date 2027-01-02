package __PKG__;

import java.util.ArrayList;

/** Roda o motor contra um Better Anime local (php -S) e um Better Mangá falso. Uso: java ImportaTest <código> */
public class ImportaTest {
    public static void main(String[] a) throws Exception {
        ImportaEngine e = new ImportaEngine(a[0], "http://127.0.0.1:8088", "http://127.0.0.1:8095/rest/v1", new ImportaEngine.Host() {
            public void changed(ImportaEngine x) { }
            public void log(String l) { System.out.println("log: " + l); }
        });
        e.run(new ArrayList<Long>());
        System.out.println("1a: " + e.phase + " | " + e.status + " | " + Json.stringify(e.snapshot().get("have")) + " " + Json.stringify(e.snapshot().get("errors")));
        ImportaEngine f = new ImportaEngine(a[0], "http://127.0.0.1:8088", "http://127.0.0.1:8095/rest/v1", new ImportaEngine.Host() {
            public void changed(ImportaEngine x) { }
            public void log(String l) { System.out.println("log2: " + l); }
        });
        f.run(new ArrayList<Long>(), 40);
        System.out.println("2a: " + f.phase + " | " + f.status);
    }
}
