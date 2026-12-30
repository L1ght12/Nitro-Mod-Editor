# Editor mod

Prototipo indipendente per Android 7.0 e versioni successive. L'app apre un
file Nintendo DS dal selettore di Android e legge gli archivi delle zone, del
terreno e degli eventi di Pokémon Nero 2 (`IREO`) e Bianco 2 (`IRDO`).
La ROM viene letta in sola lettura. L'app funziona offline.

1. Apri **Editor mod** e scegli la ROM `.nds`.
2. Per la prova di Alisopoli, lascia selezionata la zona iniziale e scegli
   **NPC 4 · Maglietta arancione**. Trascina il personaggio oppure usa le frecce.
3. Dai un nome al pacchetto, tocca **Esporta .nnmod** e salva il file.
4. Importa il pacchetto dal menu **Mods** di Nitro-Native e riapri il gioco.

Il file esportato è uno ZIP con `mod.properties` e `npc.tsv`. Le coordinate
sono assolute. Il pacchetto contiene solo le posizioni cambiate durante la
sessione. La visualizzazione è una griglia schematica basata sul primo livello
di collisione presente nella ROM. I personaggi sono numerati per UID, e
quelli su binario sono esclusi. I personaggi condizionati da script sono
mostrati nella loro posizione originale definita nella ROM.

## Avvio dal sorgente

Apri `web/index.html` in un browser moderno. Il selettore file del browser
consente di aprire la ROM e di scaricare il pacchetto senza il wrapper Android.

Per creare l'APK di prova, con Android SDK Platform 35, Build Tools 35.0.0,
un JDK e `zip` disponibili, esegui `./build-android.sh`. Il percorso
predefinito dell'APK è `build/Editor-Mod-Android.apk`, firmato con una chiave
locale di prova. Il progetto usa le definizioni dei formati documentate in
`tools/atlas.py` e `docs/mods.md` del progetto Nitro-Native.

## Anteprima 3D di Alisopoli

La vista 3D si apre selezionando Alisopoli (zona 427). Legge i modelli del
terreno, gli oggetti della mappa, gli sprite supportati e la telecamera
dalla ROM scelta. L'anteprima usa la variante base dell'area e gli sprite
fermi. Il pulsante **Vista griglia** permette di confrontare le coordinate.
Trascina lo sfondo per spostare la telecamera, le figure per riposizionare
gli NPC e usa i pulsanti o il gesto con due dita per lo zoom. La vista 3D
richiede WebGL. I formati non riconosciuti possono apparire come parti
mancanti o come segnaposto numerati.

## Blocchi ROM

Il pulsante **Blocchi ROM** mostra le caselle bloccate del terreno nella
vista 3D e nella griglia. In 3D le caselle rosse e arancioni usano lo
stesso strato allineato al terreno, visibile anche sopra i modelli.
La quota di ogni casella viene letta dal terreno della ROM. Se quei
dati sono indisponibili, la griglia usa un piano per blocco di mappa.
Il formato della mappa registra le posizioni dei
modelli e i blocchi del terreno, senza un collegamento tra una casella e
il singolo modello.

In **Oggetti**, le caselle rosse sono i blocchi fissi della mappa e quelle
arancioni sono i blocchi collegati al modello selezionato. L'editor cerca
le caselle bloccate della ROM lungo la sezione alla base del modello e
delle sue parti, come una porta separata. Quando la sezione del corpo
principale rimane aperta, usa il contorno convesso come stima.
Le sporgenze entro 1/128 di casella oltre una linea della griglia vengono
ignorate nell'abbinamento.
Le caselle rivendicate da più modelli restano rosse.
Puoi trascinare il modello o usare le frecce e passare a **Vista griglia**
per controllare le caselle liberate e quelle spostate, anche sotto gli
edifici. Questa modalità è un'anteprima.
