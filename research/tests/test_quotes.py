"""quotes: una cita solo pasa si está, letra a letra y cifra a cifra, en el texto."""

from __future__ import annotations

import pytest

from perfact.quotes import MIN_CHARS_SHORT, Haystack, squash, verify

# Texto «de PDF»: palabra partida con guion, ligadura, comillas tipográficas y coma decimal.
TEXT = ("We evaluate the proposed con-\ntroller on a real robot. The ﬁnal policy reaches a success rate of 23% in the "
        "“open drawer” task, with a learning rate of 0.05 and 1,5 m of reach.")


def test_cita_literal_devuelve_su_tramo():
    match = verify("The ﬁnal policy reaches a success rate of 23%", TEXT)
    assert match is not None
    assert TEXT[match.start:match.end] == "The ﬁnal policy reaches a success rate of 23%"


@pytest.mark.parametrize("quote", [
    "We evaluate the proposed controller on a real robot",  # guion de corte de línea
    "The final policy reaches a success rate",  # ligadura ﬁ en el texto
    'in the "open drawer" task, with a learning rate',  # comillas rectas frente a tipográficas
    "THE FINAL POLICY REACHES A SUCCESS RATE OF 23%",  # mayúsculas
    "The  final   policy\nreaches a success rate of 23 %",  # espacios de más
    "Thefinalpolicy reaches a successrate of 23%",  # espacios de menos
    "with a learning rate of 0.05 and 1.5 m of reach",  # coma decimal frente a punto
])
def test_sobrevive_a_lo_que_estropea_un_pdf(quote: str):
    assert verify(quote, TEXT) is not None


def test_ligaduras_y_guiones_tambien_en_la_cita():
    text = "The flow field is refined with a state-of-the-art diffusion model."
    assert verify("The ﬂow ﬁeld is reﬁned with a state‑of‑the‑art diffusion model", text) is not None


@pytest.mark.parametrize("quote", [
    "The final policy reaches a failure rate of 23%",  # una palabra cambiada
    "The final policy reaches a success rate of 32%",  # cifras bailadas
    "The final policy reaches a success rate of 2.3%",  # un decimal que no estaba
    "with a learning rate of 0.5 and 1,5 m of reach",  # 0.5 no es 0.05
    "with a learning rate of 0.05 and 15 m of reach",  # 15 no es 1,5
    "The final policy never reaches a success rate of 23%",  # una palabra añadida
])
def test_rechaza_una_palabra_o_una_cifra_cambiada(quote: str):
    assert verify(quote, TEXT) is None


def test_cifra_mas_larga_en_la_cita_que_en_el_texto():
    assert verify("with a learning rate of 0.05 in every run", "with a learning rate of 0.5 in every run") is None


@pytest.mark.parametrize(("quote", "text"), [
    ("5% of the trials succeeded on the real hardware", "In total 95% of the trials succeeded on the real hardware."),
    ("5 and 1,5 m of reach for the arm", "a learning rate of 0.05 and 1,5 m of reach for the arm"),
    ("the policy reached a success rate of 9", "the policy reached a success rate of 95% on average"),
    ("improves the baseline by a factor of 1", "improves the baseline by a factor of 1.5 in simulation"),
])
def test_rechaza_una_cifra_cortada_en_el_borde_de_la_cita(quote: str, text: str):
    assert verify(quote, text) is None


def test_la_cifra_entera_en_el_borde_si_vale():
    text = "In total 95% of the trials succeeded. Later, 5% of the trials succeeded on the real hardware."
    match = verify("5% of the trials succeeded on the real hardware", text)
    assert match is not None and text[match.start:match.end] == "5% of the trials succeeded on the real hardware"
    assert verify("the policy reached a success rate of 95", "the policy reached a success rate of 95% on average")
    assert verify("12 tasks were evaluated in 2023", "Table 3. 12 tasks were evaluated in 2023. All passed.")


def test_cita_demasiado_corta_no_prueba_nada():
    assert verify("a real robot", TEXT) is None
    assert verify("a real robot", TEXT, min_chars=MIN_CHARS_SHORT) is not None
    assert verify("UR5", "Tested on a UR5 arm.", min_chars=MIN_CHARS_SHORT) is None


@pytest.mark.parametrize("quote", ["", "   ", "...", "“ ” — !"])
def test_cita_vacia(quote: str):
    assert verify(quote, TEXT) is None


@pytest.mark.parametrize("quote", [
    "We evaluate the proposed controller ... a success rate of 23%",
    "We evaluate the proposed controller [...] a success rate of 23%",
    "We evaluate the proposed controller … a success rate of 23%",
    "We evaluate the proposed controller [ … ] a success rate of 23% ... learning rate of 0.05",
])
def test_puntos_suspensivos_en_orden(quote: str):
    match = verify(quote, TEXT)
    assert match is not None
    assert len(match.spans) == quote.count("…") + quote.count("...") + 1
    assert all(a < b for a, b in match.spans)
    assert all(first[1] <= second[0] for first, second in zip(match.spans, match.spans[1:], strict=False))


def test_puntos_suspensivos_en_desorden_o_con_un_trozo_inventado():
    assert verify("a success rate of 23% ... We evaluate the proposed controller", TEXT) is None
    assert verify("We evaluate the proposed controller ... a success rate of 99%", TEXT) is None


def test_puntos_suspensivos_los_trozos_tienen_que_estar_cerca():
    text = "The gripper closes on contact. " + "Filler sentence about nothing. " * 40 + "The object is lifted slowly."
    quote = "The gripper closes on contact ... The object is lifted slowly"
    assert Haystack(text).find(quote) is not None
    assert Haystack(text).find(quote, max_gap=200) is None


def test_puntos_suspensivos_prueba_la_siguiente_aparicion_del_primer_trozo():
    text = ("The robot opens the drawer. " + "Unrelated filler text goes here. " * 30
            + "The robot opens the drawer. Then it grasps the red cup.")
    match = Haystack(text).find("The robot opens the drawer ... Then it grasps the red cup", max_gap=100)
    assert match is not None
    assert match.start == text.rindex("The robot opens the drawer")
    assert text[match.spans[1][0]:match.spans[1][1]] == "Then it grasps the red cup"


def test_los_tramos_apuntan_al_texto_original():
    match = verify("the proposed controller on a real robot", TEXT)
    assert match is not None
    assert TEXT[match.start:match.end] == "the proposed con-\ntroller on a real robot"
    match = verify("“open drawer” task, with a learning rate", "x" * 7 + " " + TEXT)
    assert match is not None and match.start == 8 + TEXT.index("“open") + 1  # las comillas no cuentan


def test_squash_guarda_la_posicion_de_cada_caracter():
    squashed, pos = squash("ﬁn 1,5 % — Ok")
    assert squashed == "fin1.5%ok"
    assert pos == [0, 0, 1, 3, 4, 5, 7, 11, 12]


def test_start_y_end_acotan_la_busqueda():
    sentence = "the gripper closes on the object"
    text = f"First, {sentence}. Much later, {sentence} again."
    hay = Haystack(text)
    first, second = text.index(sentence), text.rindex(sentence)
    assert hay.find(sentence).start == first
    assert hay.find(sentence, start=first + 1).start == second
    assert hay.find(sentence, start=second).start == second
    assert hay.find(sentence, start=second + 1) is None
    assert hay.find(sentence, end=first + len(sentence)).start == first
    assert hay.find(sentence, end=first + len(sentence) - 1) is None  # a caballo del límite
    assert hay.find(sentence, start=first + 1, end=second + len(sentence) - 1) is None
