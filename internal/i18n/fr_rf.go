package i18n

// French texts of internal/rf.
func init() {
	Register("fr", map[string]string{
		// Warnings.
		"Reflection above 1": "Réflexion supérieure à 1",
		"|Γ| is above 1 across the sweep: the calibration does not match this setup (other cable, other range, or stale cal). Recalibrate this profile.": "|Γ| est supérieur à 1 sur tout le balayage : la calibration ne correspond pas à ce montage (autre câble, autre plage ou calibration périmée). Recalibrez ce profil.",
		"No antenna?": "Pas d’antenne ?",
		"|Γ| ≈ 1 everywhere: open or shorted cable, nothing connected, or a broken connector.": "|Γ| ≈ 1 partout : câble ouvert ou en court-circuit, rien de branché, ou connecteur cassé.",
		"Calibration does not match this setup":                                                "La calibration ne correspond pas à ce montage",
		"|Γ| is above 1 from %.1f to %.1f MHz, which an antenna cannot do: the calibration was made with another cable or adapter, for another range, or is stale. Recalibrate at the end of the cable you measure with.": "|Γ| est supérieur à 1 de %.1f à %.1f MHz, ce qu’une antenne ne peut pas faire : la calibration a été faite avec un autre câble ou adaptateur, pour une autre plage, ou est périmée. Recalibrez au bout du câble avec lequel vous mesurez.",
		"Looks lossy / resistive (fake?)": "Semble à pertes / résistive (contrefaçon ?)",
		"SWR is low and flat across a wide sweep with almost no reactance swing. A real antenna is only matched near resonance: this behaves like a resistor or a very lossy antenna.": "Le ROS est bas et plat sur un large balayage, avec presque aucune variation de réactance. Une vraie antenne n’est adaptée qu’autour de la résonance : ceci se comporte comme une résistance ou une antenne à très fortes pertes.",
		"Noisy measurement": "Mesure bruitée",
		"The trace jitters from point to point (about %.3f RMS |ΔΓ|, %.0f× a NanoVNA's normal noise): check the connector and cable, then recalibrate.": "La courbe fluctue d’un point à l’autre (environ %.3f RMS |ΔΓ|, %.0f× le bruit normal d’un NanoVNA) : vérifiez le connecteur et le câble, puis recalibrez.",
		"Consecutive sweeps differ randomly (about %.3f RMS |ΔΓ|, %.0f× a NanoVNA's normal noise): check the connector and cable, then recalibrate.":    "Des balayages consécutifs diffèrent de façon aléatoire (environ %.3f RMS |ΔΓ|, %.0f× le bruit normal d’un NanoVNA) : vérifiez le connecteur et le câble, puis recalibrez.",

		// Steps in the trace.
		"Step in the trace at %s":                                        "Saut dans la courbe à %s",
		"%.1f MHz (and %d more)":                                         "%.1f MHz (et %d autres)",
		"an instrument artefact":                                         "un artefact de l’instrument",
		"the NanoVNA changes harmonic mode at %.0f MHz":                  "le NanoVNA change de mode harmonique à %.0f MHz",
		"%s between two points: %s.":                                     "%s entre deux points : %s.",
		"The reflection jumps by |ΔΓ| %.3f (SWR above 99 on both sides)": "La réflexion saute de |ΔΓ| %.3f (ROS supérieur à 99 des deux côtés)",
		"SWR jumps from %s to %s":                                        "Le ROS passe de %s à %s",
		"In harmonic mode the H4 really generates a third or a fifth of the frequency, and the antenna reflects that part too, unlike the calibration load: this most likely leaves the step, which a calibration cannot remove. It is an instrument effect, not the antenna; compare values across it with care. The resonance search ignores it. If the step also shows with the 50 Ω load connected, the calibration is stale: recalibrate this range.": "En mode harmonique, le H4 génère réellement un tiers ou un cinquième de la fréquence, et l’antenne réfléchit aussi cette part, contrairement à la charge de calibration : c’est très probablement ce qui laisse ce saut, qu’une calibration ne peut pas supprimer. C’est un effet de l’instrument, pas de l’antenne ; comparez les valeurs de part et d’autre avec prudence. La recherche de résonance l’ignore. Si le saut apparaît aussi avec la charge 50 Ω connectée, la calibration est périmée : recalibrez cette plage.",

		// Dips and bands.
		"No reference bands.": "Aucune bande de référence.",
		"≈%d× the %.1f MHz dip: probably a higher-order mode, tune the fundamental instead.": "≈%d× le creux à %.1f MHz : probablement un mode d’ordre supérieur, accordez plutôt le fondamental.",
		"In the %s band (%+.1f MHz from %.2f MHz).":                                          "Dans la bande %s (%+.1f MHz par rapport à %.2f MHz).",
		"Not near a LoRa band.":       "Loin d’une bande LoRa.",
		"%.1f MHz below the %s band.": "%.1f MHz sous la bande %s.",
		"%.1f MHz above the %s band.": "%.1f MHz au-dessus de la bande %s.",
		"%.1f MHz above the %s band (%.1f–%.1f MHz). If this is a monopole/dipole/whip it is too short: lengthen it by about %.1f %%.": "%.1f MHz au-dessus de la bande %s (%.1f–%.1f MHz). S’il s’agit d’un monopole, d’un dipôle ou d’un fouet, il est trop court : rallongez-le d’environ %.1f %%.",
		"%.1f MHz below the %s band (%.1f–%.1f MHz). If this is a monopole/dipole/whip it is too long: shorten it by about %.1f %%.":   "%.1f MHz sous la bande %s (%.1f–%.1f MHz). S’il s’agit d’un monopole, d’un dipôle ou d’un fouet, il est trop long : raccourcissez-le d’environ %.1f %%.",

		// Effect of a change against REF.
		"%.0f MHz dip":                 "creux à %.0f MHz",
		"new dip at %.1f MHz (SWR %s)": "nouveau creux à %.1f MHz (ROS %s)",
		"%s: gone":                     "%s : disparu",
		"no dip":                       "pas de creux",
		"SWR %s→%s":                    "ROS %s→%s",

		// Acceptance.
		"the band SWR limit must be between 1.1 and 10":                         "la limite de ROS dans la bande doit être comprise entre 1.1 et 10",
		"custom tolerance: give ± 0.001–20 % or ± 0.001–500 MHz":                "tolérance personnalisée : indiquez ± 0.001–20 % ou ± 0.001–500 MHz",
		"unknown resonance tolerance %q (auto, tight, normal, loose or custom)": "tolérance de résonance %q inconnue (auto, tight, normal, loose ou custom)",
		"the band is not covered at SWR < %s: no detuning is acceptable":        "la bande n’est pas couverte à ROS < %s : aucun désaccord n’est acceptable",
		"no measured curve with an SWR < %s region yet":                         "aucune courbe mesurée avec une zone à ROS < %s pour l’instant",
		"resonance Auto %s (%.2f %%: the band stays below SWR %s)":              "résonance Auto %s (%.2f %% : la bande reste sous un ROS de %s)",
		"resonance Auto (%s)":    "résonance Auto (%s)",
		"resonance ± %s %% (%s)": "résonance ± %s %% (%s)",
		"band SWR < %s, %s":      "ROS dans la bande < %s, %s",

		// Setup check.
		"Holding the cable 10–20 cm below the antenna": "Tenir le câble 10–20 cm sous l’antenne",
		"Touching the cable near the VNA":              "Toucher le câble près du VNA",
		"Step %s":                                      "Étape %s",
		"%s moved the resonance by %s MHz (%.0f %% of the ± %.2f MHz window)":                                              "%s a déplacé la résonance de %s MHz (%.0f %% de la fenêtre de ± %.2f MHz)",
		"%s changed the curve (no resonance to compare)":                                                                   "%s a modifié la courbe (aucune résonance à comparer)",
		", the band's worst SWR %.2f → %.2f":                                                                               ", le plus mauvais ROS de la bande %.2f → %.2f",
		", RMS |ΔΓ| %.4f: within the noise or too small to change a verdict.":                                              ", RMS |ΔΓ| %.4f : dans le bruit ou trop faible pour changer un verdict.",
		", RMS |ΔΓ| %.4f: a small, measurable effect.":                                                                     ", RMS |ΔΓ| %.4f : un effet faible mais mesurable.",
		", RMS |ΔΓ| %.4f: the cable is part of the antenna.":                                                               ", RMS |ΔΓ| %.4f : le câble fait partie de l’antenne.",
		"The SWR looks better with the hand: that is loss (the hand absorbs power), not a better antenna.":                 "Le ROS paraît meilleur avec la main : ce sont des pertes (la main absorbe de la puissance), pas une meilleure antenne.",
		"Cable is quiet: measurements are trustworthy":                                                                     "Câble sans influence : les mesures sont fiables",
		"Touching the cable does not change the reading beyond the noise: what you measure is the antenna, not the cable.": "Toucher le câble ne modifie pas la mesure au-delà du bruit : vous mesurez l’antenne, pas le câble.",
		"cable quiet (touch: %s, %.0f %% of the window)":                                                                   "câble sans influence (contact : %s, %.0f %% de la fenêtre)",
		"Cable has a small effect":                                                                                         "Le câble a un faible effet",
		"Touching the cable changes the reading a little (%s when touched). Fine for tuning; a clip-on ferrite at the feed point removes it, and the final installation is the reference.": "Toucher le câble modifie un peu la mesure (%s au contact). Acceptable pour accorder ; une ferrite clipsable au point d’alimentation l’élimine, et l’installation finale reste la référence.",
		"cable slightly sensitive (touch: %s, %.0f %% of the window)": "câble légèrement sensible (contact : %s, %.0f %% de la fenêtre)",
		"The cable is part of the antenna":                            "Le câble fait partie de l’antenne",
		"Shift of %s when touched: common-mode current flows on the coax shield, so the cable radiates and detunes the antenna. Add ferrite at the feed point (clip-on ferrites or a sleeve balun) and measure in the final installation; the hand-held reading is not the real performance.": "Décalage de %s au contact : un courant de mode commun circule sur la tresse du coaxial, donc le câble rayonne et désaccorde l’antenne. Ajoutez de la ferrite au point d’alimentation (ferrites clipsables ou balun manchon) et mesurez dans l’installation finale ; la mesure tenue à la main ne reflète pas les vraies performances.",
		"cable is part of the antenna (touch: %s, %.0f %% of the window): add a choke at the feed point": "le câble fait partie de l’antenne (contact : %s, %.0f %% de la fenêtre) : ajoutez une self de choc au point d’alimentation",
		"The SWR looked better when touched: loss masks mismatch; less is radiated.":                     "Le ROS paraissait meilleur au contact : les pertes masquent la désadaptation ; moins de puissance est rayonnée.",

		// Trim.
		"Resonance is above the target: the element is too short. Do not cut: cutting raises the resonance even more. Lengthen it by about %.1f mm (solder on wire or add an extension), or accept the offset.": "La résonance est au-dessus de la cible : le brin est trop court. Ne coupez pas : couper élève encore la résonance. Rallongez-le d’environ %.1f mm (souder un fil ou ajouter une rallonge), ou acceptez l’écart.",
		"On target: leave it.": "Sur la cible : n’y touchez pas.",
		"Resonance is below the target: the element is too long. Cut %.1f mm (learnt from this antenna's log).":                                          "La résonance est sous la cible : le brin est trop long. Coupez %.1f mm (appris du journal de cette antenne).",
		"this antenna's MHz/mm is not learnt yet, and a cut wire cannot be made longer again. Log the result: the next estimate uses what this cut did.": "le MHz/mm de cette antenne n’est pas encore appris, et un fil coupé ne peut pas être rallongé. Notez le résultat dans le journal : la prochaine estimation utilisera l’effet de cette coupe.",
		"Resonance is below the target: the element is too long, but only by about %.1f mm. Trim less than %.1f mm at a time and measure: %s":            "La résonance est sous la cible : le brin est trop long, mais de %.1f mm environ seulement. Coupez moins de %.1f mm à la fois et mesurez : %s",
		"Resonance is below the target: the element is too long. First cut: %.1f mm (full estimate %.1f mm). Cut only %.0f %% now: %s":                   "La résonance est sous la cible : le brin est trop long. Première coupe : %.1f mm (estimation complète %.1f mm). Ne coupez que %.0f %% maintenant : %s",
		"The log is inconsistent (resonance did not rise when the element got shorter); using the textbook slope. Check the logged lengths.":             "Le journal est incohérent (la résonance n’a pas monté quand le brin a raccourci) ; la pente théorique est utilisée. Vérifiez les longueurs notées.",
	})
}
