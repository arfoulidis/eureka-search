// Port of Apache Lucene GreekStemmer (Apache-2.0), itself an implementation of
// Georgios Ntais, "Development of a Stemmer for the Greek Language".
// Input MUST be lowercased, tonos-stripped, final sigma folded to sigma.
// Source: Apache Lucene analysis/el/GreekStemmer.java (Apache-2.0).

const endsWithVowel = (w: string) => w.length > 0 && 'αεηιουω'.includes(w[w.length - 1]!);
const endsWithVowelNoY = (w: string) => w.length > 0 && 'αεηιοω'.includes(w[w.length - 1]!);

  function rule0(w: string): string {
  if (w.length > 9 && (w.endsWith("καθεστωτοσ") || w.endsWith("καθεστωτων")))
    return w.slice(0, -4);

  if (w.length > 8 && (w.endsWith("γεγονοτοσ") || w.endsWith("γεγονοτων"))) return w.slice(0, -4);

  if (w.length > 8 && w.endsWith("καθεστωτα")) return w.slice(0, -3);

  if (w.length > 7 && (w.endsWith("τατογιου") || w.endsWith("τατογιων"))) return w.slice(0, -4);

  if (w.length > 7 && w.endsWith("γεγονοτα")) return w.slice(0, -3);

  if (w.length > 7 && w.endsWith("καθεστωσ")) return w.slice(0, -2);

  if (w.length > 6 && (w.endsWith("σκαγιου"))
      || w.endsWith("σκαγιων")
      || w.endsWith("ολογιου")
      || w.endsWith("ολογιων")
      || w.endsWith("κρεατοσ")
      || w.endsWith("κρεατων")
      || w.endsWith("περατοσ")
      || w.endsWith("περατων")
      || w.endsWith("τερατοσ")
      || w.endsWith("τερατων")) return w.slice(0, -4);

  if (w.length > 6 && w.endsWith("τατογια")) return w.slice(0, -3);

  if (w.length > 6 && w.endsWith("γεγονοσ")) return w.slice(0, -2);

  if (w.length > 5
      && (w.endsWith("φαγιου")
          || w.endsWith("φαγιων")
          || w.endsWith("σογιου")
          || w.endsWith("σογιων"))) return w.slice(0, -4);

  if (w.length > 5
      && (w.endsWith("σκαγια")
          || w.endsWith("ολογια")
          || w.endsWith("κρεατα")
          || w.endsWith("περατα")
          || w.endsWith("τερατα"))) return w.slice(0, -3);

  if (w.length > 4
      && (w.endsWith("φαγια")
          || w.endsWith("σογια")
          || w.endsWith("φωτοσ")
          || w.endsWith("φωτων"))) return w.slice(0, -3);

  if (w.length > 4
      && (w.endsWith("κρεασ") || w.endsWith("περασ") || w.endsWith("τερασ")))
    return w.slice(0, -2);

  if (w.length > 3 && w.endsWith("φωτα")) return w.slice(0, -2);

  if (w.length > 2 && w.endsWith("φωσ")) return w.slice(0, -1);

  return w;
}

function rule1(w: string): string {
  if (w.length > 4 && (w.endsWith("αδεσ") || w.endsWith("αδων"))) {
    w = w.slice(0, -4);
    if (!(w.endsWith("οκ")
        || w.endsWith("μαμ")
        || w.endsWith("μαν")
        || w.endsWith("μπαμπ")
        || w.endsWith("πατερ")
        || w.endsWith("γιαγι")
        || w.endsWith("νταντ")
        || w.endsWith("κυρ")
        || w.endsWith("θει")
        || w.endsWith("πεθερ"))) w += 'αδ';
  }
  return w;
}

function rule2(w: string): string {
  if (w.length > 4 && (w.endsWith("εδεσ") || w.endsWith("εδων"))) {
    w = w.slice(0, -4);
    if (w.endsWith("οπ")
        || w.endsWith("ιπ")
        || w.endsWith("εμπ")
        || w.endsWith("υπ")
        || w.endsWith("γηπ")
        || w.endsWith("δαπ")
        || w.endsWith("κρασπ")
        || w.endsWith("μιλ")) w += 'εδ';
  }
  return w;
}

function rule3(w: string): string {
  if (w.length > 5 && (w.endsWith("ουδεσ") || w.endsWith("ουδων"))) {
    w = w.slice(0, -5);
    if (w.endsWith("αρκ")
        || w.endsWith("καλιακ")
        || w.endsWith("πεταλ")
        || w.endsWith("λιχ")
        || w.endsWith("πλεξ")
        || w.endsWith("σκ")
        || w.endsWith("σ")
        || w.endsWith("φλ")
        || w.endsWith("φρ")
        || w.endsWith("βελ")
        || w.endsWith("λουλ")
        || w.endsWith("χν")
        || w.endsWith("σπ")
        || w.endsWith("τραγ")
        || w.endsWith("φε")) w += 'ουδ';
  }
  return w;
}

const exc4 = new Set<string>(["θ", "δ", "ελ", "γαλ", "ν", "π", "ιδ", "παρ"]);

function rule4(w: string): string {
  if (w.length > 3 && (w.endsWith("εωσ") || w.endsWith("εων"))) {
    w = w.slice(0, -3);
    if (exc4.has(w)) w += 'ε';
  }
  return w;
}

function rule5(w: string): string {
  if (w.length > 2 && w.endsWith("ια")) {
    w = w.slice(0, -2);
    if (endsWithVowel(w)) w += 'ι';
  } else if (w.length > 3 && (w.endsWith("ιου") || w.endsWith("ιων"))) {
    w = w.slice(0, -3);
    if (endsWithVowel(w)) w += 'ι';
  }
  return w;
}

const exc6 = new Set<string>([
            "αλ", "αδ", "ενδ", "αμαν", "αμμοχαλ", "ηθ", "ανηθ", "αντιδ", "φυσ", "βρωμ", "γερ",
            "εξωδ", "καλπ", "καλλιν", "καταδ", "μουλ", "μπαν", "μπαγιατ", "μπολ", "μποσ", "νιτ",
            "ξικ", "συνομηλ", "πετσ", "πιτσ", "πικαντ", "πλιατσ", "ποστελν", "πρωτοδ", "σερτ",
            "συναδ", "τσαμ", "υποδ", "φιλον", "φυλοδ", "χασ"]);

function rule6(w: string): string {
  let removed = false;
  if (w.length > 3 && (w.endsWith("ικα") || w.endsWith("ικο") || w.endsWith("ικη"))) {
    w = w.slice(0, -3);
    removed = true;
  } else if (w.length > 4 && (w.endsWith("ικου") || w.endsWith("ικων") || w.endsWith("ικησ"))) {
    w = w.slice(0, -4);
    removed = true;
  }

  if (removed) {
    if (endsWithVowel(w) || exc6.has(w)) w += 'ικ';
  }
  return w;
}

const exc7 = new Set<string>([
            "αναπ", "αποθ", "αποκ", "αποστ", "βουβ", "ξεθ", "ουλ", "πεθ", "πικρ", "ποτ", "σιχ",
            "χ"]);

function rule7(w: string): string {
  if (w.length == 5 && w.endsWith("αγαμε")) return w.slice(0, -1);

  if (w.length > 7 && w.endsWith("ηθηκαμε")) w = w.slice(0, -7);
  else if (w.length > 6 && w.endsWith("ουσαμε")) w = w.slice(0, -6);
  else if (w.length > 5
      && (w.endsWith("αγαμε") || w.endsWith("ησαμε") || w.endsWith("ηκαμε")))
    w = w.slice(0, -5);

  if (w.length > 3 && w.endsWith("αμε")) {
    w = w.slice(0, -3);
    if (exc7.has(w)) w += 'αμ';
  }

  return w;
}

const exc8a = new Set<string>(["τρ", "τσ"]);

const exc8b = new Set<string>([
            "βετερ",
            "βουλκ",
            "βραχμ",
            "γ",
            "δραδουμ",
            "θ",
            "καλπουζ",
            "καστελ",
            "κορμορ",
            "λαοπλ",
            "μωαμεθ",
            "μ",
            "μουσουλμ",
            "ν",
            "ουλ",
            "π",
            "πελεκ",
            "πλ",
            "πολισ",
            "πορτολ",
            "σαρακατσ",
            "σουλτ",
            "τσαρλατ",
            "ορφ",
            "τσιγγ",
            "τσοπ",
            "φωτοστεφ",
            "χ",
            "ψυχοπλ",
            "αγ",
            "ορφ",
            "γαλ",
            "γερ",
            "δεκ",
            "διπλ",
            "αμερικαν",
            "ουρ",
            "πιθ",
            "πουριτ",
            "σ",
            "ζωντ",
            "ικ",
            "καστ",
            "κοπ",
            "λιχ",
            "λουθηρ",
            "μαιντ",
            "μελ",
            "σιγ",
            "σπ",
            "στεγ",
            "τραγ",
            "τσαγ",
            "φ",
            "ερ",
            "αδαπ",
            "αθιγγ",
            "αμηχ",
            "ανικ",
            "ανοργ",
            "απηγ",
            "απιθ",
            "ατσιγγ",
            "βασ",
            "βασκ",
            "βαθυγαλ",
            "βιομηχ",
            "βραχυκ",
            "διατ",
            "διαφ",
            "ενοργ",
            "θυσ",
            "καπνοβιομηχ",
            "καταγαλ",
            "κλιβ",
            "κοιλαρφ",
            "λιβ",
            "μεγλοβιομηχ",
            "μικροβιομηχ",
            "νταβ",
            "ξηροκλιβ",
            "ολιγοδαμ",
            "ολογαλ",
            "πενταρφ",
            "περηφ",
            "περιτρ",
            "πλατ",
            "πολυδαπ",
            "πολυμηχ",
            "στεφ",
            "ταβ",
            "τετ",
            "υπερηφ",
            "υποκοπ",
            "χαμηλοδαπ",
            "ψηλοταβ"]);

function rule8(w: string): string {
  let removed = false;

  if (w.length > 8 && w.endsWith("ιουντανε")) {
    w = w.slice(0, -8);
    removed = true;
  } else if (w.length > 7 && w.endsWith("ιοντανε")
      || w.endsWith("ουντανε")
      || w.endsWith("ηθηκανε")) {
    w = w.slice(0, -7);
    removed = true;
  } else if (w.length > 6 && w.endsWith("ιοτανε")
      || w.endsWith("οντανε")
      || w.endsWith("ουσανε")) {
    w = w.slice(0, -6);
    removed = true;
  } else if (w.length > 5 && w.endsWith("αγανε")
      || w.endsWith("ησανε")
      || w.endsWith("οτανε")
      || w.endsWith("ηκανε")) {
    w = w.slice(0, -5);
    removed = true;
  }

  if (removed && exc8a.has(w)) {
    // add -αγαν (we removed > 4 chars so it's safe)
    w += 'αγαν';
  }

  if (w.length > 3 && w.endsWith("ανε")) {
    w = w.slice(0, -3);
    if (endsWithVowelNoY(w) || exc8b.has(w)) {
      w += 'αν';
    }
  }

  return w;
}

const exc9 = new Set<string>([
            "αβαρ", "βεν", "εναρ", "αβρ", "αδ", "αθ", "αν", "απλ", "βαρον", "ντρ", "σκ", "κοπ",
            "μπορ", "νιφ", "παγ", "παρακαλ", "σερπ", "σκελ", "συρφ", "τοκ", "υ", "δ", "εμ",
            "θαρρ", "θ"]);

function rule9(w: string): string {
  if (w.length > 5 && w.endsWith("ησετε")) w = w.slice(0, -5);

  if (w.length > 3 && w.endsWith("ετε")) {
    w = w.slice(0, -3);
    if (exc9.has(w)
        || endsWithVowelNoY(w)
        || w.endsWith("οδ")
        || w.endsWith("αιρ")
        || w.endsWith("φορ")
        || w.endsWith("ταθ")
        || w.endsWith("διαθ")
        || w.endsWith("σχ")
        || w.endsWith("ενδ")
        || w.endsWith("ευρ")
        || w.endsWith("τιθ")
        || w.endsWith("υπερθ")
        || w.endsWith("ραθ")
        || w.endsWith("ενθ")
        || w.endsWith("ροθ")
        || w.endsWith("σθ")
        || w.endsWith("πυρ")
        || w.endsWith("αιν")
        || w.endsWith("συνδ")
        || w.endsWith("συν")
        || w.endsWith("συνθ")
        || w.endsWith("χωρ")
        || w.endsWith("πον")
        || w.endsWith("βρ")
        || w.endsWith("καθ")
        || w.endsWith("ευθ")
        || w.endsWith("εκθ")
        || w.endsWith("νετ")
        || w.endsWith("ρον")
        || w.endsWith("αρκ")
        || w.endsWith("βαρ")
        || w.endsWith("βολ")
        || w.endsWith("ωφελ")) {
      w += 'ετ';
    }
  }

  return w;
}

function rule10(w: string): string {
  if (w.length > 5 && (w.endsWith("οντασ") || w.endsWith("ωντασ"))) {
    w = w.slice(0, -5);
    if (w.length == 3 && w.endsWith("αρχ")) {
      w += 'οντ';
    }
    if (w.endsWith("κρε")) {
      w += 'ωντ';
    }
  }

  return w;
}

function rule11(w: string): string {
  if (w.length > 6 && w.endsWith("ομαστε")) {
    w = w.slice(0, -6);
    if (w.length == 2 && w.endsWith("ον")) {
      w += 'ομαστ';
    }
  } else if (w.length > 7 && w.endsWith("ιομαστε")) {
    w = w.slice(0, -7);
    if (w.length == 2 && w.endsWith("ον")) {
      w += 'ομαστ';
    }
  }
  return w;
}

const exc12a = new Set<string>(["π", "απ", "συμπ", "ασυμπ", "ακαταπ", "αμεταμφ"]);

const exc12b = new Set<string>(["αλ", "αρ", "εκτελ", "ζ", "μ", "ξ", "παρακαλ", "αρ", "προ", "νισ"]);

function rule12(w: string): string {
  if (w.length > 5 && w.endsWith("ιεστε")) {
    w = w.slice(0, -5);
    if (exc12a.has(w)) w += 'ιεστ';
  }

  if (w.length > 4 && w.endsWith("εστε")) {
    w = w.slice(0, -4);
    if (exc12b.has(w)) w += 'εστ';
  }

  return w;
}

const exc13 = new Set<string>(["διαθ", "θ", "παρακαταθ", "προσθ", "συνθ"]);

function rule13(w: string): string {
  if (w.length > 6 && w.endsWith("ηθηκεσ")) {
    w = w.slice(0, -6);
  } else if (w.length > 5 && (w.endsWith("ηθηκα") || w.endsWith("ηθηκε"))) {
    w = w.slice(0, -5);
  }

  let removed = false;

  if (w.length > 4 && w.endsWith("ηκεσ")) {
    w = w.slice(0, -4);
    removed = true;
  } else if (w.length > 3 && (w.endsWith("ηκα") || w.endsWith("ηκε"))) {
    w = w.slice(0, -3);
    removed = true;
  }

  if (removed
      && (exc13.has(w)
          || w.endsWith("σκωλ")
          || w.endsWith("σκουλ")
          || w.endsWith("ναρθ")
          || w.endsWith("σφ")
          || w.endsWith("οθ")
          || w.endsWith("πιθ"))) {
    w += 'ηκ';
  }

  return w;
}

const exc14 = new Set<string>([
            "φαρμακ",
            "χαδ",
            "αγκ",
            "αναρρ",
            "βρομ",
            "εκλιπ",
            "λαμπιδ",
            "λεχ",
            "μ",
            "πατ",
            "ρ",
            "λ",
            "μεδ",
            "μεσαζ",
            "υποτειν",
            "αμ",
            "αιθ",
            "ανηκ",
            "δεσποζ",
            "ενδιαφερ",
            "δε",
            "δευτερευ",
            "καθαρευ",
            "πλε",
            "τσα"]);

function rule14(w: string): string {
  let removed = false;

  if (w.length > 5 && w.endsWith("ουσεσ")) {
    w = w.slice(0, -5);
    removed = true;
  } else if (w.length > 4 && (w.endsWith("ουσα") || w.endsWith("ουσε"))) {
    w = w.slice(0, -4);
    removed = true;
  }

  if (removed
      && (exc14.has(w)
          || endsWithVowel(w)
          || w.endsWith("ποδαρ")
          || w.endsWith("βλεπ")
          || w.endsWith("πανταχ")
          || w.endsWith("φρυδ")
          || w.endsWith("μαντιλ")
          || w.endsWith("μαλλ")
          || w.endsWith("κυματ")
          || w.endsWith("λαχ")
          || w.endsWith("ληγ")
          || w.endsWith("φαγ")
          || w.endsWith("ομ")
          || w.endsWith("πρωτ"))) {
    w += 'ουσ';
  }

  return w;
}

const exc15a = new Set<string>([
            "αβαστ",
            "πολυφ",
            "αδηφ",
            "παμφ",
            "ρ",
            "ασπ",
            "αφ",
            "αμαλ",
            "αμαλλι",
            "ανυστ",
            "απερ",
            "ασπαρ",
            "αχαρ",
            "δερβεν",
            "δροσοπ",
            "ξεφ",
            "νεοπ",
            "νομοτ",
            "ολοπ",
            "ομοτ",
            "προστ",
            "προσωποπ",
            "συμπ",
            "συντ",
            "τ",
            "υποτ",
            "χαρ",
            "αειπ",
            "αιμοστ",
            "ανυπ",
            "αποτ",
            "αρτιπ",
            "διατ",
            "εν",
            "επιτ",
            "κροκαλοπ",
            "σιδηροπ",
            "λ",
            "ναυ",
            "ουλαμ",
            "ουρ",
            "π",
            "τρ",
            "μ"]);

const exc15b = new Set<string>(["ψοφ", "ναυλοχ"]);

function rule15(w: string): string {
  let removed = false;
  if (w.length > 4 && w.endsWith("αγεσ")) {
    w = w.slice(0, -4);
    removed = true;
  } else if (w.length > 3 && (w.endsWith("αγα") || w.endsWith("αγε"))) {
    w = w.slice(0, -3);
    removed = true;
  }

  if (removed) {
    const cond1 =
        exc15a.has(w)
            || w.endsWith("οφ")
            || w.endsWith("πελ")
            || w.endsWith("χορτ")
            || w.endsWith("λλ")
            || w.endsWith("σφ")
            || w.endsWith("ρπ")
            || w.endsWith("φρ")
            || w.endsWith("πρ")
            || w.endsWith("λοχ")
            || w.endsWith("σμην");

    const cond2 = exc15b.has(w) || w.endsWith("κολλ");

    if (cond1 && !cond2) w += 'αγ';
  }

  return w;
}

const exc16 = new Set<string>(["ν", "χερσον", "δωδεκαν", "ερημον", "μεγαλον", "επταν"]);

function rule16(w: string): string {
  let removed = false;
  if (w.length > 4 && w.endsWith("ησου")) {
    w = w.slice(0, -4);
    removed = true;
  } else if (w.length > 3 && (w.endsWith("ησε") || w.endsWith("ησα"))) {
    w = w.slice(0, -3);
    removed = true;
  }

  if (removed && exc16.has(w)) w += 'ησ';

  return w;
}

const exc17 = new Set<string>([
            "ασβ", "σβ", "αχρ", "χρ", "απλ", "αειμν", "δυσχρ", "ευχρ", "κοινοχρ", "παλιμψ"]);

function rule17(w: string): string {
  if (w.length > 4 && w.endsWith("ηστε")) {
    w = w.slice(0, -4);
    if (exc17.has(w)) w += 'ηστ';
  }

  return w;
}

const exc18 = new Set<string>(["ν", "ρ", "σπι", "στραβομουτσ", "κακομουτσ", "εξων"]);

function rule18(w: string): string {
  let removed = false;

  if (w.length > 6 && (w.endsWith("ησουνε") || w.endsWith("ηθουνε"))) {
    w = w.slice(0, -6);
    removed = true;
  } else if (w.length > 4 && w.endsWith("ουνε")) {
    w = w.slice(0, -4);
    removed = true;
  }

  if (removed && exc18.has(w)) {
    w += 'ουν';
  }
  return w;
}

const exc19 = new Set<string>(["παρασουσ", "φ", "χ", "ωριοπλ", "αζ", "αλλοσουσ", "ασουσ"]);

function rule19(w: string): string {
  let removed = false;

  if (w.length > 6 && (w.endsWith("ησουμε") || w.endsWith("ηθουμε"))) {
    w = w.slice(0, -6);
    removed = true;
  } else if (w.length > 4 && w.endsWith("ουμε")) {
    w = w.slice(0, -4);
    removed = true;
  }

  if (removed && exc19.has(w)) {
    w += 'ουμ';
  }
  return w;
}

function rule20(w: string): string {
  if (w.length > 5 && (w.endsWith("ματων") || w.endsWith("ματοσ"))) w = w.slice(0, -4);
  else if (w.length > 4 && w.endsWith("ματα")) w = w.slice(0, -3);
  return w;
}

function rule21(w: string): string {
  if (w.length > 9 && w.endsWith("ιοντουσαν")) return w.slice(0, -9);

  if (w.length > 8
      && (w.endsWith("ιομασταν")
          || w.endsWith("ιοσασταν")
          || w.endsWith("ιουμαστε")
          || w.endsWith("οντουσαν"))) return w.slice(0, -8);

  if (w.length > 7
      && (w.endsWith("ιεμαστε")
          || w.endsWith("ιεσαστε")
          || w.endsWith("ιομουνα")
          || w.endsWith("ιοσαστε")
          || w.endsWith("ιοσουνα")
          || w.endsWith("ιουνται")
          || w.endsWith("ιουνταν")
          || w.endsWith("ηθηκατε")
          || w.endsWith("ομασταν")
          || w.endsWith("οσασταν")
          || w.endsWith("ουμαστε"))) return w.slice(0, -7);

  if (w.length > 6
      && (w.endsWith("ιομουν")
          || w.endsWith("ιονταν")
          || w.endsWith("ιοσουν")
          || w.endsWith("ηθειτε")
          || w.endsWith("ηθηκαν")
          || w.endsWith("ομουνα")
          || w.endsWith("οσαστε")
          || w.endsWith("οσουνα")
          || w.endsWith("ουνται")
          || w.endsWith("ουνταν")
          || w.endsWith("ουσατε"))) return w.slice(0, -6);

  if (w.length > 5
      && (w.endsWith("αγατε")
          || w.endsWith("ιεμαι")
          || w.endsWith("ιεται")
          || w.endsWith("ιεσαι")
          || w.endsWith("ιοταν")
          || w.endsWith("ιουμα")
          || w.endsWith("ηθεισ")
          || w.endsWith("ηθουν")
          || w.endsWith("ηκατε")
          || w.endsWith("ησατε")
          || w.endsWith("ησουν")
          || w.endsWith("ομουν")
          || w.endsWith("ονται")
          || w.endsWith("ονταν")
          || w.endsWith("οσουν")
          || w.endsWith("ουμαι")
          || w.endsWith("ουσαν"))) return w.slice(0, -5);

  if (w.length > 4
      && (w.endsWith("αγαν")
          || w.endsWith("αμαι")
          || w.endsWith("ασαι")
          || w.endsWith("αται")
          || w.endsWith("ειτε")
          || w.endsWith("εσαι")
          || w.endsWith("εται")
          || w.endsWith("ηδεσ")
          || w.endsWith("ηδων")
          || w.endsWith("ηθει")
          || w.endsWith("ηκαν")
          || w.endsWith("ησαν")
          || w.endsWith("ησει")
          || w.endsWith("ησεσ")
          || w.endsWith("ομαι")
          || w.endsWith("οταν"))) return w.slice(0, -4);

  if (w.length > 3
      && (w.endsWith("αει")
          || w.endsWith("εισ")
          || w.endsWith("ηθω")
          || w.endsWith("ησω")
          || w.endsWith("ουν")
          || w.endsWith("ουσ"))) return w.slice(0, -3);

  if (w.length > 2
      && (w.endsWith("αν")
          || w.endsWith("ασ")
          || w.endsWith("αω")
          || w.endsWith("ει")
          || w.endsWith("εσ")
          || w.endsWith("ησ")
          || w.endsWith("οι")
          || w.endsWith("οσ")
          || w.endsWith("ου")
          || w.endsWith("υσ")
          || w.endsWith("ων"))) return w.slice(0, -2);

  if (w.length > 1 && endsWithVowel(w)) return w.slice(0, -1);

  return w;
}

function rule22(w: string): string {
  if (w.endsWith("εστερ") || w.endsWith("εστατ")) return w.slice(0, -5);

  if (w.endsWith("οτερ")
      || w.endsWith("οτατ")
      || w.endsWith("υτερ")
      || w.endsWith("υτατ")
      || w.endsWith("ωτερ")
      || w.endsWith("ωτατ")) return w.slice(0, -4);

  return w;
}

const RULES = [rule0, rule1, rule2, rule3, rule4, rule5, rule6, rule7, rule8, rule9, rule10,
  rule11, rule12, rule13, rule14, rule15, rule16, rule17, rule18, rule19, rule20];

export function stemGreek(word: string): string {
  if (word.length < 4) return word;
  let w = word;
  for (const r of RULES) w = r(w);
  if (w.length === word.length) w = rule21(w);
  return rule22(w);
}
