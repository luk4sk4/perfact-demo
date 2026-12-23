"""Apellidos: qué parte del nombre va en una cita.

OpenAlex, arXiv y Crossref dan el nombre seguido («Juan José Arnadillo Pérez») y no dicen dónde
empieza el apellido. Quedarse con la última palabra cita mal a casi todos los autores españoles
(«Pérez» por «Arnadillo Pérez») y a los que llevan partícula («Silva» por «da Silva»).
"""

from __future__ import annotations

import re
import unicodedata

_PARTICLES = set("de del della di da do dos das du van von der den ter ten la las los le bin ibn al el".split())
# Nombres de pila que llevan partícula: «María del Carmen García», «José de Jesús Pérez».
_BEFORE_GIVEN = set("maria mª ma jose juan ana rosa".split())
_GIVEN_AFTER = set("carmen pilar mar rosario jesus dolores angeles angel dios rocio mercedes luz sol cruz nieves "
                   "consuelo valle amparo milagros".split())
# Segundos nombres frecuentes: «Juan José Pérez» lleva un solo apellido.
_GIVEN = set(
    "jose juan maria luis carlos antonio manuel miguel angel javier jesus francisco pedro pablo david daniel "
    "alberto alejandro fernando jorge rafael ramon enrique eduardo ignacio andres ricardo roberto diego victor "
    "mario sergio raul ruben oscar ivan adrian alvaro gabriel guillermo felipe felix hector hugo joaquin julio "
    "marcos nicolas oriol jordi xavier teresa isabel carmen ana elena laura cristina marta lucia paula sofia "
    "pilar rosa beatriz patricia silvia eva irene julia alicia andrea victoria mercedes dolores esther ines "
    "adelaida antonia josefa luisa carolina veronica monica natalia gloria "
    "john james michael thomas william robert joseph paul peter mark anne ann mary jane elizabeth marie lee "
    "edward george henry charles christopher anthony".split())
# Apellidos españoles muy frecuentes que no acaban en -ez (los que sí, los delata la terminación).
_SPANISH = set(
    "garcia martin ruiz moreno alonso romero navarro torres gil serrano blanco molina morales ortega delgado "
    "castro ortiz rubio marin sanz iglesias medina garrido cortes castillo santos lozano guerrero cano prieto "
    "cruz calvo gallego vidal leon herrera marquez cabrera flores campos vega fuentes carrasco diaz caballero "
    "nieto reyes aguilar pascual santana herrero montero lorenzo hidalgo ibanez ferrer duran santiago mora "
    "vicente arias vargas carmona crespo roman pastor soto saez velasco soler moya esteban parra bravo gallardo "
    "rojas pardo merino franco espinosa izquierdo lara rivas silva rivera casado arroyo redondo camacho rey vera "
    "otero luque montes rios carrillo marcos sierra segura soriano barrio lazaro".split())


def plain(text: str) -> str:
    """Sin tildes ni eñes: para comparar y para las claves de BibTeX."""
    return "".join(c for c in unicodedata.normalize("NFD", text) if not unicodedata.combining(c))


def _spanish(word: str) -> bool:
    w = plain(word).lower()
    return w in _SPANISH or (len(w) > 4 and w.endswith("ez"))


def split_name(name: str) -> tuple[str, str]:
    """(nombre de pila, apellidos). «Apellido, Nombre» se respeta tal cual."""
    if "," in name:
        last, given = name.split(",", 1)
        if last.strip() and given.strip():
            return " ".join(given.split()), " ".join(last.split())
    parts = name.replace(",", " ").split()
    if len(parts) < 2:
        return "", parts[0] if parts else name
    # Una partícula abre el apellido, menos dentro de un nombre de pila («María del Carmen»).
    i = 1
    while i < len(parts) - 1:
        if plain(parts[i]).lower() in _PARTICLES:
            j = i
            while j < len(parts) - 1 and plain(parts[j]).lower() in _PARTICLES:
                j += 1
            if plain(parts[i - 1]).lower() in _BEFORE_GIVEN and plain(parts[j]).lower() in _GIVEN_AFTER and j < len(parts) - 1:
                i = j + 1
                continue
            # «Pablo García de la Torre»: lo que va delante también es apellido.
            start = i - 1 if i >= 2 and _spanish(parts[i - 1]) else i
            return " ".join(parts[:start]), " ".join(parts[start:])
        i += 1
    before = parts[-2]
    # shortcut: los dos apellidos se reconocen por listas de nombres frecuentes; uno muy raro («Oihan
    # Etxe Bilbao») se cita por el último. Lo exacto sería pedir a Crossref el apellido por separado.
    double = (len(parts) >= 3 and "." not in before and len(before) > 1 and plain(before).lower() not in _GIVEN
              and (_spanish(parts[-1]) or _spanish(before)))
    cut = len(parts) - (2 if double else 1)
    return " ".join(parts[:cut]), " ".join(parts[cut:])


def surname(name: str) -> str:
    return split_name(name)[1]


def initials(name: str) -> str:
    """«Juan José» → «J. J.»; «Jean-Pierre» → «J.-P.»."""
    out = []
    for word in split_name(name)[0].split():
        bits = [b for b in re.split(r"-", word) if b[:1].isalpha()]
        if bits:
            out.append("-".join(f"{b[0].upper()}." for b in bits))
    return " ".join(out)
