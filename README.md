# Energie Adviseur

Toont of het nu een goed moment is om stroom te verbruiken, op basis van de day-ahead prijs (Ecopower Dynamische Burgerstroom), de zonne-opbrengst van de panelen en de batterij.

## Gebruiken zonder eigen server (iPad, iPhone, pc)

De app staat als statische site op GitHub Pages. Een geplande taak ([.github/workflows/prices.yml](.github/workflows/prices.yml)) haalt elk uur de prijzen op en bewaart ze in `data/`. De app leest dat bestand.

### Eenmalig opzetten

1. Maak een account op github.com.
2. Maak een nieuwe **Public** repository, bv. `energie-adviseur` (zonder README).
3. In deze map, in een terminal:
   ```
   git init
   git add .
   git commit -m "Energie Adviseur"
   git branch -M main
   git remote add origin https://github.com/<jouw-naam>/energie-adviseur.git
   git push -u origin main
   ```
4. Op GitHub: **Settings → Pages → Build and deployment**: bron *Deploy from a branch*, branch `main`, map `/ (root)`.
5. Op GitHub: tabblad **Actions** → *Prijzen bijwerken* → **Run workflow** (eenmalig, om meteen verse prijzen te hebben).
6. Open na een minuut `https://<jouw-naam>.github.io/energie-adviseur/`.

### Op de iPad of iPhone

Open de link in Safari, tik op **Delen** en kies **Zet op beginscherm**. Instellingen (kWp, helling, batterij, netkosten) vul je op elk toestel apart in; ze blijven op dat toestel bewaard.

### Goed om te weten

- De prijzen worden elk uur opgehaald; de prijzen voor morgen verschijnen meestal rond 13u.
- De repository is publiek. Je persoonlijke instellingen staan niet in de repository maar alleen in je browser. Enkel de standaardwaarden in `advisor.js` (locatie Walem, 5 kWp, ...) zijn publiek zichtbaar.
- GitHub kan geplande taken stoppen na 60 dagen zonder activiteit in de repository. Start ze dan opnieuw via het tabblad Actions.

## Lokaal draaien (pc)

`start.bat` of `python server.py`, dan `http://localhost:8080`. Die server haalt de prijzen zelf op.
