// Port of Apache Lucene GreekStemmer (Apache-2.0), itself an implementation of
// Georgios Ntais, "Development of a Stemmer for the Greek Language".
// Input MUST be lowercased, tonos-stripped, final sigma folded to sigma.
// Generated mechanically by ref/port.py from ref/GreekStemmer.java; do not hand-edit rules.

function endsWith(s: string[], len: number, suffix: string): boolean {
  const n = suffix.length;
  if (n > len) return false;
  for (let i = n - 1; i >= 0; i--) if (s[len - (n - i)] !== suffix[i]) return false;
  return true;
}

function endsWithVowel(s: string[], len: number): boolean {
  return len !== 0 && 'αεηιουω'.includes(s[len - 1]!);
}

function endsWithVowelNoY(s: string[], len: number): boolean {
  return len !== 0 && 'αεηιοω'.includes(s[len - 1]!);
}

function inSet(set: Set<string>, s: string[], len: number): boolean {
  return set.has(s.slice(0, len).join(''));
}

  function rule0(s: string[], len: number): number {
  if (len > 9 && (endsWith(s, len, "καθεστωτοσ") || endsWith(s, len, "καθεστωτων")))
    return len - 4;

  if (len > 8 && (endsWith(s, len, "γεγονοτοσ") || endsWith(s, len, "γεγονοτων"))) return len - 4;

  if (len > 8 && endsWith(s, len, "καθεστωτα")) return len - 3;

  if (len > 7 && (endsWith(s, len, "τατογιου") || endsWith(s, len, "τατογιων"))) return len - 4;

  if (len > 7 && endsWith(s, len, "γεγονοτα")) return len - 3;

  if (len > 7 && endsWith(s, len, "καθεστωσ")) return len - 2;

  if (len > 6 && (endsWith(s, len, "σκαγιου"))
      || endsWith(s, len, "σκαγιων")
      || endsWith(s, len, "ολογιου")
      || endsWith(s, len, "ολογιων")
      || endsWith(s, len, "κρεατοσ")
      || endsWith(s, len, "κρεατων")
      || endsWith(s, len, "περατοσ")
      || endsWith(s, len, "περατων")
      || endsWith(s, len, "τερατοσ")
      || endsWith(s, len, "τερατων")) return len - 4;

  if (len > 6 && endsWith(s, len, "τατογια")) return len - 3;

  if (len > 6 && endsWith(s, len, "γεγονοσ")) return len - 2;

  if (len > 5
      && (endsWith(s, len, "φαγιου")
          || endsWith(s, len, "φαγιων")
          || endsWith(s, len, "σογιου")
          || endsWith(s, len, "σογιων"))) return len - 4;

  if (len > 5
      && (endsWith(s, len, "σκαγια")
          || endsWith(s, len, "ολογια")
          || endsWith(s, len, "κρεατα")
          || endsWith(s, len, "περατα")
          || endsWith(s, len, "τερατα"))) return len - 3;

  if (len > 4
      && (endsWith(s, len, "φαγια")
          || endsWith(s, len, "σογια")
          || endsWith(s, len, "φωτοσ")
          || endsWith(s, len, "φωτων"))) return len - 3;

  if (len > 4
      && (endsWith(s, len, "κρεασ") || endsWith(s, len, "περασ") || endsWith(s, len, "τερασ")))
    return len - 2;

  if (len > 3 && endsWith(s, len, "φωτα")) return len - 2;

  if (len > 2 && endsWith(s, len, "φωσ")) return len - 1;

  return len;
}

function rule1(s: string[], len: number): number {
  if (len > 4 && (endsWith(s, len, "αδεσ") || endsWith(s, len, "αδων"))) {
    len -= 4;
    if (!(endsWith(s, len, "οκ")
        || endsWith(s, len, "μαμ")
        || endsWith(s, len, "μαν")
        || endsWith(s, len, "μπαμπ")
        || endsWith(s, len, "πατερ")
        || endsWith(s, len, "γιαγι")
        || endsWith(s, len, "νταντ")
        || endsWith(s, len, "κυρ")
        || endsWith(s, len, "θει")
        || endsWith(s, len, "πεθερ"))) len += 2; // add back -αδ
  }
  return len;
}

function rule2(s: string[], len: number): number {
  if (len > 4 && (endsWith(s, len, "εδεσ") || endsWith(s, len, "εδων"))) {
    len -= 4;
    if (endsWith(s, len, "οπ")
        || endsWith(s, len, "ιπ")
        || endsWith(s, len, "εμπ")
        || endsWith(s, len, "υπ")
        || endsWith(s, len, "γηπ")
        || endsWith(s, len, "δαπ")
        || endsWith(s, len, "κρασπ")
        || endsWith(s, len, "μιλ")) len += 2; // add back -εδ
  }
  return len;
}

function rule3(s: string[], len: number): number {
  if (len > 5 && (endsWith(s, len, "ουδεσ") || endsWith(s, len, "ουδων"))) {
    len -= 5;
    if (endsWith(s, len, "αρκ")
        || endsWith(s, len, "καλιακ")
        || endsWith(s, len, "πεταλ")
        || endsWith(s, len, "λιχ")
        || endsWith(s, len, "πλεξ")
        || endsWith(s, len, "σκ")
        || endsWith(s, len, "σ")
        || endsWith(s, len, "φλ")
        || endsWith(s, len, "φρ")
        || endsWith(s, len, "βελ")
        || endsWith(s, len, "λουλ")
        || endsWith(s, len, "χν")
        || endsWith(s, len, "σπ")
        || endsWith(s, len, "τραγ")
        || endsWith(s, len, "φε")) len += 3; // add back -ουδ
  }
  return len;
}

const exc4 = new Set<string>(["θ", "δ", "ελ", "γαλ", "ν", "π", "ιδ", "παρ"]);

function rule4(s: string[], len: number): number {
  if (len > 3 && (endsWith(s, len, "εωσ") || endsWith(s, len, "εων"))) {
    len -= 3;
    if (inSet(exc4, s, len)) len++; // add back -ε
  }
  return len;
}

function rule5(s: string[], len: number): number {
  if (len > 2 && endsWith(s, len, "ια")) {
    len -= 2;
    if (endsWithVowel(s, len)) len++; // add back -ι
  } else if (len > 3 && (endsWith(s, len, "ιου") || endsWith(s, len, "ιων"))) {
    len -= 3;
    if (endsWithVowel(s, len)) len++; // add back -ι
  }
  return len;
}

const exc6 = new Set<string>([
            "αλ", "αδ", "ενδ", "αμαν", "αμμοχαλ", "ηθ", "ανηθ", "αντιδ", "φυσ", "βρωμ", "γερ",
            "εξωδ", "καλπ", "καλλιν", "καταδ", "μουλ", "μπαν", "μπαγιατ", "μπολ", "μποσ", "νιτ",
            "ξικ", "συνομηλ", "πετσ", "πιτσ", "πικαντ", "πλιατσ", "ποστελν", "πρωτοδ", "σερτ",
            "συναδ", "τσαμ", "υποδ", "φιλον", "φυλοδ", "χασ"]);

function rule6(s: string[], len: number): number {
  let removed = false;
  if (len > 3 && (endsWith(s, len, "ικα") || endsWith(s, len, "ικο"))) {
    len -= 3;
    removed = true;
  } else if (len > 4 && (endsWith(s, len, "ικου") || endsWith(s, len, "ικων"))) {
    len -= 4;
    removed = true;
  }

  if (removed) {
    if (endsWithVowel(s, len) || inSet(exc6, s, len)) len += 2; // add back -ικ
  }
  return len;
}

const exc7 = new Set<string>([
            "αναπ", "αποθ", "αποκ", "αποστ", "βουβ", "ξεθ", "ουλ", "πεθ", "πικρ", "ποτ", "σιχ",
            "χ"]);

function rule7(s: string[], len: number): number {
  if (len == 5 && endsWith(s, len, "αγαμε")) return len - 1;

  if (len > 7 && endsWith(s, len, "ηθηκαμε")) len -= 7;
  else if (len > 6 && endsWith(s, len, "ουσαμε")) len -= 6;
  else if (len > 5
      && (endsWith(s, len, "αγαμε") || endsWith(s, len, "ησαμε") || endsWith(s, len, "ηκαμε")))
    len -= 5;

  if (len > 3 && endsWith(s, len, "αμε")) {
    len -= 3;
    if (inSet(exc7, s, len)) len += 2; // add back -αμ
  }

  return len;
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

function rule8(s: string[], len: number): number {
  let removed = false;

  if (len > 8 && endsWith(s, len, "ιουντανε")) {
    len -= 8;
    removed = true;
  } else if (len > 7 && endsWith(s, len, "ιοντανε")
      || endsWith(s, len, "ουντανε")
      || endsWith(s, len, "ηθηκανε")) {
    len -= 7;
    removed = true;
  } else if (len > 6 && endsWith(s, len, "ιοτανε")
      || endsWith(s, len, "οντανε")
      || endsWith(s, len, "ουσανε")) {
    len -= 6;
    removed = true;
  } else if (len > 5 && endsWith(s, len, "αγανε")
      || endsWith(s, len, "ησανε")
      || endsWith(s, len, "οτανε")
      || endsWith(s, len, "ηκανε")) {
    len -= 5;
    removed = true;
  }

  if (removed && inSet(exc8a, s, len)) {
    // add -αγαν (we removed > 4 chars so it's safe)
    len += 4;
    s[len - 4] = 'α';
    s[len - 3] = 'γ';
    s[len - 2] = 'α';
    s[len - 1] = 'ν';
  }

  if (len > 3 && endsWith(s, len, "ανε")) {
    len -= 3;
    if (endsWithVowelNoY(s, len) || inSet(exc8b, s, len)) {
      len += 2; // add back -αν
    }
  }

  return len;
}

const exc9 = new Set<string>([
            "αβαρ", "βεν", "εναρ", "αβρ", "αδ", "αθ", "αν", "απλ", "βαρον", "ντρ", "σκ", "κοπ",
            "μπορ", "νιφ", "παγ", "παρακαλ", "σερπ", "σκελ", "συρφ", "τοκ", "υ", "δ", "εμ",
            "θαρρ", "θ"]);

function rule9(s: string[], len: number): number {
  if (len > 5 && endsWith(s, len, "ησετε")) len -= 5;

  if (len > 3 && endsWith(s, len, "ετε")) {
    len -= 3;
    if (inSet(exc9, s, len)
        || endsWithVowelNoY(s, len)
        || endsWith(s, len, "οδ")
        || endsWith(s, len, "αιρ")
        || endsWith(s, len, "φορ")
        || endsWith(s, len, "ταθ")
        || endsWith(s, len, "διαθ")
        || endsWith(s, len, "σχ")
        || endsWith(s, len, "ενδ")
        || endsWith(s, len, "ευρ")
        || endsWith(s, len, "τιθ")
        || endsWith(s, len, "υπερθ")
        || endsWith(s, len, "ραθ")
        || endsWith(s, len, "ενθ")
        || endsWith(s, len, "ροθ")
        || endsWith(s, len, "σθ")
        || endsWith(s, len, "πυρ")
        || endsWith(s, len, "αιν")
        || endsWith(s, len, "συνδ")
        || endsWith(s, len, "συν")
        || endsWith(s, len, "συνθ")
        || endsWith(s, len, "χωρ")
        || endsWith(s, len, "πον")
        || endsWith(s, len, "βρ")
        || endsWith(s, len, "καθ")
        || endsWith(s, len, "ευθ")
        || endsWith(s, len, "εκθ")
        || endsWith(s, len, "νετ")
        || endsWith(s, len, "ρον")
        || endsWith(s, len, "αρκ")
        || endsWith(s, len, "βαρ")
        || endsWith(s, len, "βολ")
        || endsWith(s, len, "ωφελ")) {
      len += 2; // add back -ετ
    }
  }

  return len;
}

function rule10(s: string[], len: number): number {
  if (len > 5 && (endsWith(s, len, "οντασ") || endsWith(s, len, "ωντασ"))) {
    len -= 5;
    if (len == 3 && endsWith(s, len, "αρχ")) {
      len += 3; // add back *ντ
      s[len - 3] = 'ο';
    }
    if (endsWith(s, len, "κρε")) {
      len += 3; // add back *ντ
      s[len - 3] = 'ω';
    }
  }

  return len;
}

function rule11(s: string[], len: number): number {
  if (len > 6 && endsWith(s, len, "ομαστε")) {
    len -= 6;
    if (len == 2 && endsWith(s, len, "ον")) {
      len += 5; // add back -ομαστ
    }
  } else if (len > 7 && endsWith(s, len, "ιομαστε")) {
    len -= 7;
    if (len == 2 && endsWith(s, len, "ον")) {
      len += 5;
      s[len - 5] = 'ο';
      s[len - 4] = 'μ';
      s[len - 3] = 'α';
      s[len - 2] = 'σ';
      s[len - 1] = 'τ';
    }
  }
  return len;
}

const exc12a = new Set<string>(["π", "απ", "συμπ", "ασυμπ", "ακαταπ", "αμεταμφ"]);

const exc12b = new Set<string>(["αλ", "αρ", "εκτελ", "ζ", "μ", "ξ", "παρακαλ", "αρ", "προ", "νισ"]);

function rule12(s: string[], len: number): number {
  if (len > 5 && endsWith(s, len, "ιεστε")) {
    len -= 5;
    if (inSet(exc12a, s, len)) len += 4; // add back -ιεστ
  }

  if (len > 4 && endsWith(s, len, "εστε")) {
    len -= 4;
    if (inSet(exc12b, s, len)) len += 3; // add back -εστ
  }

  return len;
}

const exc13 = new Set<string>(["διαθ", "θ", "παρακαταθ", "προσθ", "συνθ"]);

function rule13(s: string[], len: number): number {
  if (len > 6 && endsWith(s, len, "ηθηκεσ")) {
    len -= 6;
  } else if (len > 5 && (endsWith(s, len, "ηθηκα") || endsWith(s, len, "ηθηκε"))) {
    len -= 5;
  }

  let removed = false;

  if (len > 4 && endsWith(s, len, "ηκεσ")) {
    len -= 4;
    removed = true;
  } else if (len > 3 && (endsWith(s, len, "ηκα") || endsWith(s, len, "ηκε"))) {
    len -= 3;
    removed = true;
  }

  if (removed
      && (inSet(exc13, s, len)
          || endsWith(s, len, "σκωλ")
          || endsWith(s, len, "σκουλ")
          || endsWith(s, len, "ναρθ")
          || endsWith(s, len, "σφ")
          || endsWith(s, len, "οθ")
          || endsWith(s, len, "πιθ"))) {
    len += 2; // add back the -ηκ
  }

  return len;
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

function rule14(s: string[], len: number): number {
  let removed = false;

  if (len > 5 && endsWith(s, len, "ουσεσ")) {
    len -= 5;
    removed = true;
  } else if (len > 4 && (endsWith(s, len, "ουσα") || endsWith(s, len, "ουσε"))) {
    len -= 4;
    removed = true;
  }

  if (removed
      && (inSet(exc14, s, len)
          || endsWithVowel(s, len)
          || endsWith(s, len, "ποδαρ")
          || endsWith(s, len, "βλεπ")
          || endsWith(s, len, "πανταχ")
          || endsWith(s, len, "φρυδ")
          || endsWith(s, len, "μαντιλ")
          || endsWith(s, len, "μαλλ")
          || endsWith(s, len, "κυματ")
          || endsWith(s, len, "λαχ")
          || endsWith(s, len, "ληγ")
          || endsWith(s, len, "φαγ")
          || endsWith(s, len, "ομ")
          || endsWith(s, len, "πρωτ"))) {
    len += 3; // add back -ουσ
  }

  return len;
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

function rule15(s: string[], len: number): number {
  let removed = false;
  if (len > 4 && endsWith(s, len, "αγεσ")) {
    len -= 4;
    removed = true;
  } else if (len > 3 && (endsWith(s, len, "αγα") || endsWith(s, len, "αγε"))) {
    len -= 3;
    removed = true;
  }

  if (removed) {
    const cond1 =
        inSet(exc15a, s, len)
            || endsWith(s, len, "οφ")
            || endsWith(s, len, "πελ")
            || endsWith(s, len, "χορτ")
            || endsWith(s, len, "λλ")
            || endsWith(s, len, "σφ")
            || endsWith(s, len, "ρπ")
            || endsWith(s, len, "φρ")
            || endsWith(s, len, "πρ")
            || endsWith(s, len, "λοχ")
            || endsWith(s, len, "σμην");

    const cond2 = inSet(exc15b, s, len) || endsWith(s, len, "κολλ");

    if (cond1 && !cond2) len += 2; // add back -αγ
  }

  return len;
}

const exc16 = new Set<string>(["ν", "χερσον", "δωδεκαν", "ερημον", "μεγαλον", "επταν"]);

function rule16(s: string[], len: number): number {
  let removed = false;
  if (len > 4 && endsWith(s, len, "ησου")) {
    len -= 4;
    removed = true;
  } else if (len > 3 && (endsWith(s, len, "ησε") || endsWith(s, len, "ησα"))) {
    len -= 3;
    removed = true;
  }

  if (removed && inSet(exc16, s, len)) len += 2; // add back -ησ

  return len;
}

const exc17 = new Set<string>([
            "ασβ", "σβ", "αχρ", "χρ", "απλ", "αειμν", "δυσχρ", "ευχρ", "κοινοχρ", "παλιμψ"]);

function rule17(s: string[], len: number): number {
  if (len > 4 && endsWith(s, len, "ηστε")) {
    len -= 4;
    if (inSet(exc17, s, len)) len += 3; // add back the -ηστ
  }

  return len;
}

const exc18 = new Set<string>(["ν", "ρ", "σπι", "στραβομουτσ", "κακομουτσ", "εξων"]);

function rule18(s: string[], len: number): number {
  let removed = false;

  if (len > 6 && (endsWith(s, len, "ησουνε") || endsWith(s, len, "ηθουνε"))) {
    len -= 6;
    removed = true;
  } else if (len > 4 && endsWith(s, len, "ουνε")) {
    len -= 4;
    removed = true;
  }

  if (removed && inSet(exc18, s, len)) {
    len += 3;
    s[len - 3] = 'ο';
    s[len - 2] = 'υ';
    s[len - 1] = 'ν';
  }
  return len;
}

const exc19 = new Set<string>(["παρασουσ", "φ", "χ", "ωριοπλ", "αζ", "αλλοσουσ", "ασουσ"]);

function rule19(s: string[], len: number): number {
  let removed = false;

  if (len > 6 && (endsWith(s, len, "ησουμε") || endsWith(s, len, "ηθουμε"))) {
    len -= 6;
    removed = true;
  } else if (len > 4 && endsWith(s, len, "ουμε")) {
    len -= 4;
    removed = true;
  }

  if (removed && inSet(exc19, s, len)) {
    len += 3;
    s[len - 3] = 'ο';
    s[len - 2] = 'υ';
    s[len - 1] = 'μ';
  }
  return len;
}

function rule20(s: string[], len: number): number {
  if (len > 5 && (endsWith(s, len, "ματων") || endsWith(s, len, "ματοσ"))) len -= 3;
  else if (len > 4 && endsWith(s, len, "ματα")) len -= 2;
  return len;
}

function rule21(s: string[], len: number): number {
  if (len > 9 && endsWith(s, len, "ιοντουσαν")) return len - 9;

  if (len > 8
      && (endsWith(s, len, "ιομασταν")
          || endsWith(s, len, "ιοσασταν")
          || endsWith(s, len, "ιουμαστε")
          || endsWith(s, len, "οντουσαν"))) return len - 8;

  if (len > 7
      && (endsWith(s, len, "ιεμαστε")
          || endsWith(s, len, "ιεσαστε")
          || endsWith(s, len, "ιομουνα")
          || endsWith(s, len, "ιοσαστε")
          || endsWith(s, len, "ιοσουνα")
          || endsWith(s, len, "ιουνται")
          || endsWith(s, len, "ιουνταν")
          || endsWith(s, len, "ηθηκατε")
          || endsWith(s, len, "ομασταν")
          || endsWith(s, len, "οσασταν")
          || endsWith(s, len, "ουμαστε"))) return len - 7;

  if (len > 6
      && (endsWith(s, len, "ιομουν")
          || endsWith(s, len, "ιονταν")
          || endsWith(s, len, "ιοσουν")
          || endsWith(s, len, "ηθειτε")
          || endsWith(s, len, "ηθηκαν")
          || endsWith(s, len, "ομουνα")
          || endsWith(s, len, "οσαστε")
          || endsWith(s, len, "οσουνα")
          || endsWith(s, len, "ουνται")
          || endsWith(s, len, "ουνταν")
          || endsWith(s, len, "ουσατε"))) return len - 6;

  if (len > 5
      && (endsWith(s, len, "αγατε")
          || endsWith(s, len, "ιεμαι")
          || endsWith(s, len, "ιεται")
          || endsWith(s, len, "ιεσαι")
          || endsWith(s, len, "ιοταν")
          || endsWith(s, len, "ιουμα")
          || endsWith(s, len, "ηθεισ")
          || endsWith(s, len, "ηθουν")
          || endsWith(s, len, "ηκατε")
          || endsWith(s, len, "ησατε")
          || endsWith(s, len, "ησουν")
          || endsWith(s, len, "ομουν")
          || endsWith(s, len, "ονται")
          || endsWith(s, len, "ονταν")
          || endsWith(s, len, "οσουν")
          || endsWith(s, len, "ουμαι")
          || endsWith(s, len, "ουσαν"))) return len - 5;

  if (len > 4
      && (endsWith(s, len, "αγαν")
          || endsWith(s, len, "αμαι")
          || endsWith(s, len, "ασαι")
          || endsWith(s, len, "αται")
          || endsWith(s, len, "ειτε")
          || endsWith(s, len, "εσαι")
          || endsWith(s, len, "εται")
          || endsWith(s, len, "ηδεσ")
          || endsWith(s, len, "ηδων")
          || endsWith(s, len, "ηθει")
          || endsWith(s, len, "ηκαν")
          || endsWith(s, len, "ησαν")
          || endsWith(s, len, "ησει")
          || endsWith(s, len, "ησεσ")
          || endsWith(s, len, "ομαι")
          || endsWith(s, len, "οταν"))) return len - 4;

  if (len > 3
      && (endsWith(s, len, "αει")
          || endsWith(s, len, "εισ")
          || endsWith(s, len, "ηθω")
          || endsWith(s, len, "ησω")
          || endsWith(s, len, "ουν")
          || endsWith(s, len, "ουσ"))) return len - 3;

  if (len > 2
      && (endsWith(s, len, "αν")
          || endsWith(s, len, "ασ")
          || endsWith(s, len, "αω")
          || endsWith(s, len, "ει")
          || endsWith(s, len, "εσ")
          || endsWith(s, len, "ησ")
          || endsWith(s, len, "οι")
          || endsWith(s, len, "οσ")
          || endsWith(s, len, "ου")
          || endsWith(s, len, "υσ")
          || endsWith(s, len, "ων"))) return len - 2;

  if (len > 1 && endsWithVowel(s, len)) return len - 1;

  return len;
}

function rule22(s: string[], len: number): number {
  if (endsWith(s, len, "εστερ") || endsWith(s, len, "εστατ")) return len - 5;

  if (endsWith(s, len, "οτερ")
      || endsWith(s, len, "οτατ")
      || endsWith(s, len, "υτερ")
      || endsWith(s, len, "υτατ")
      || endsWith(s, len, "ωτερ")
      || endsWith(s, len, "ωτατ")) return len - 4;

  return len;
}

export function stemGreek(word: string): string {
  const s = [...word];
  let len = s.length;
  if (len < 4) return word;
  const origLen = len;
  const rules = [rule0, rule1, rule2, rule3, rule4, rule5, rule6, rule7, rule8, rule9, rule10,
    rule11, rule12, rule13, rule14, rule15, rule16, rule17, rule18, rule19, rule20];
  for (const r of rules) len = r(s, len);
  if (len === origLen) len = rule21(s, len);
  return s.slice(0, rule22(s, len)).join('');
}
