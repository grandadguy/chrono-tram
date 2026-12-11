# Chrono Tram — Polyclinique (Reims)

Compte à rebours du prochain tram à l'arrêt **Polyclinique** à Bezannes
(réseau Grand Reims Mobilités), utilisable depuis un téléphone.

**En ligne : `https://grandadguy.github.io/chrono-tram/`** (GitHub Pages).

## Comment ça marche

- La page charge un **instantané d'horaires théoriques** (`tram_polyclinique.json`,
  extrait du GTFS du réseau) puis interroge en direct le **flux temps réel
  GTFS-RT** de transport.data.gouv.fr depuis le navigateur.
- Les passages sont rattachés au temps réel par `trip_id` + `stop_sequence`
  (le flux n'expose pas `stop_id`), avec repli sur l'horaire théorique.
- Le déploiement passe par **GitHub Actions** : à chaque push et **chaque jour
  à 5 h UTC**, le workflow télécharge le GTFS à jour, régénère l'instantané et
  publie le site — aucune maintenance nécessaire.
- Aucun serveur : tout tourne dans le navigateur, le dépôt est statique.

## Fichiers

```
index.html                page (GitHub Pages)
app.js                    logique autonome (GTFS-RT + horaires, dans le navigateur)
style.css                 style
build_static.py           régénère tram_polyclinique.json depuis le GTFS
.github/workflows/deploy.yml    build + déploiement Pages (quotidien)
```

## Données

| Source | URL |
|---|---|
| Temps réel GTFS-RT | `https://proxy.transport.data.gouv.fr/resource/fluo-citura-reims-gtfs-rt` |
| GTFS statique | `https://transport.data.gouv.fr/resources/80594/download` |

Arrêts tram « POLYCLINIQUE » (GTFS) : quai `193` (sud, vers Gare Champagne
TGV / Hôpital Debré) et quai `194` (nord, vers Neufchâtel). Les variantes de
service (semaine / week-end / vacances) sont filtrées via le calendrier GTFS.

## Variante serveur local (optionnelle, hors dépôt)

Un serveur local existe aussi (`chrono_tram.py` + `web/`, bibliothèque
standard Python uniquement) : il télécharge lui-même le GTFS, rafraîchit le
temps réel toutes les 15 s et sert la même interface sur
`http://localhost:8710`.
