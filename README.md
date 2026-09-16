# Reprise

**Les bons prix. Dans le dernier bordereau.**

Un outil de reprise de chiffrage pour les entreprises qui reçoivent une nouvelle version d’un bordereau Excel en cours de consultation. Reprise rapproche **l’ancien modèle, l’offre chiffrée et le nouveau modèle**, fait arbitrer les changements, puis écrit les prix validés dans le fichier du client.

[Ouvrir l’application](https://imtoocompedidiv.github.io/reprise/) · [Architecture](docs/architecture.md) · [Périmètre et sécurité](SECURITY.md) · [Contact](mailto:187574710+Imtoocompedidiv@users.noreply.github.com)

![Rapprochement de bordereaux dans Reprise](public/preview.png)

## Le cas d’usage

Votre offre est prête. Le client remplace la DPGF : des lignes changent de place, une quantité augmente, un poste disparaît et deux nouveaux apparaissent. Copier la colonne de prix à l’identique peut décaler tout le chiffrage.

Reprise retrouve les postes et distingue les informations du client de vos prix. La démonstration contient **12 postes : 7 reprises directes, 3 changements à arbitrer, 2 nouveaux postes et 1 ancien poste sans reprise**. Ce sont trois véritables fichiers XLSX, téléchargeables dans [`public/examples`](public/examples), avec un exemple fictif de rénovation intérieure.

## Ce qui fonctionne

- Import de vos fichiers XLSX, choix de la feuille, des lignes et des colonnes, aperçu avant analyse.
- Rapprochement par référence, contenu et affectation globale des candidats similaires ; une source ne peut alimenter deux postes.
- Signalement des quantités, unités, références et désignations modifiées ; rapprochements incertains soumis à vérification.
- Validation groupée des reprises directes, prix manuel, conservation d’une cellule, annulation et association manuelle.
- Écriture ciblée dans le nouveau classeur ; formules, styles, fusions et pièces non modifiées préservés.
- Relecture du résultat et contrôle structurel avant téléchargement ; rapport JSON avec sources et empreintes SHA-256.
- Sauvegarde et restauration du dossier complet dans un fichier `.reprise`.
- Traitement en Web Worker dans le navigateur. Aucun compte, serveur de traitement, téléchargement de prix vers un tiers ou clé d’API.

## Essayer en deux minutes

1. L’application ouvre le dossier d’exemple. Examinez « Cloison 72/48 » : la quantité passe de 120 à 145 m².
2. Validez les sept reprises directes. Décidez du prix de la cloison et renseignez le prix d’un nouveau poste.
3. Dans **Export**, arbitrez les postes restants ou conservez explicitement leurs cellules.
4. Téléchargez le classeur et le rapport. Ouvrez le fichier dans Excel ou LibreOffice pour recalculer les totaux.
5. Pour vos propres fichiers, choisissez **Nouveau dossier**, importez les trois versions et vérifiez le repérage proposé.

Les cellules calculées, fusionnées, masquées ou verrouillées sont bloquées. Une valeur de formule en cache n’est jamais utilisée comme prix source. Les calculs Excel ne sont pas exécutés : les caches sont invalidés et un recalcul complet est demandé à l’ouverture.

## Technique

**TypeScript strict · React · Web Worker · OOXML · affectation hongroise · arithmétique décimale exacte · SHA-256**

Le moteur n’effectue pas une conversion aller-retour de tout le classeur dans un modèle de table simplifié. Il conserve le paquet OOXML original, applique une liste d’écritures autorisées et vérifie les invariants du résultat. Les autres pièces du paquet sont conservées octet pour octet avant recompression.

Le code est réparti entre un lecteur ZIP borné, un lecteur de classeurs, un moteur de rapprochement indépendant de l’interface, un exporteur avec vérificateur structurel, un format de session et une interface d’arbitrage. [Lire les choix d’architecture](docs/architecture.md).

```sh
npm ci
npm run dev
# http://127.0.0.1:5173/reprise/

npm run check
npm run build
npm run benchmark
```

Node.js 22 ou version compatible avec Vite 8. Le fichier de verrouillage fixe les dépendances. Les tests couvrent les permutations, les conflits, les restrictions de cellules, les corruptions ZIP/XML, les reprises de session et la détection de modifications non autorisées.

### Ligne de commande

```sh
# Lecture et propositions, sans écriture de prix.
npm run cli -- analyze ancien.xlsx offre.xlsx nouveau.xlsx analyse.json

# Export d’un dossier arbitré et sauvegardé dans l’interface.
npm run cli -- export Dossier.reprise resultat.xlsx

# Vérification indépendante de l’interface.
npm run cli -- verify nouveau.xlsx resultat.xlsx resultat.xlsx.audit.json

# Seconde implémentation de lecture : nécessite Python et openpyxl >= 3.1.
python scripts/verify_excel.py nouveau.xlsx resultat.xlsx resultat.xlsx.audit.json
```

### Mesures reproductibles

Mesure locale du 16 septembre 2026, Node 22, trois classeurs synthétiques, lignes cibles inversées, prix constants ; un passage par taille, sans préchauffage garanti :

| Postes | Lecture des 3 fichiers | Rapprochement | Export + relecture + vérification |
| ------ | ---------------------: | ------------: | --------------------------------: |
| 1 000  |                 1,19 s |        0,32 s |                            1,69 s |
| 2 500  |                 2,16 s |        0,77 s |                            4,63 s |

Il s’agit d’un scénario de références uniques, pas d’un benchmark universel ni d’une mesure sur téléphone. Un ensemble très ambigu peut demander des associations manuelles. La mémoire RSS du processus atteint environ 564 Mo lors de la seconde mesure. Le script vérifie également que chaque prix retrouve la bonne référence.

## Périmètre actuel

Version **0.1** destinée à l’évaluation sur des dossiers contrôlés. Une feuille, une colonne de prix et au maximum 2 500 lignes sélectionnées par dossier. Fichiers `.xlsx` OOXML Transitional, 20 Mo chacun et 250 000 cellules lues par classeur. Les fichiers `.xls`, `.xlsm`, chiffrés, signés ou contenant des objets actifs/connexions de données ne sont pas pris en charge.

La qualité du rapprochement dépend de vos colonnes et de vos descriptions. Un score textuel n’est pas une probabilité de correspondance. Le contrôle d’intégrité ne certifie ni le prix commercial, ni les quantités du client, ni la conformité d’une offre. Vérifiez les totaux après recalcul.

Les données ne sont pas sauvegardées automatiquement. Le dossier `.reprise` contient les fichiers originaux et vos prix, sans chiffrement. La page hébergée et ses ressources sont servies par GitHub Pages ; vos classeurs sont traités sur votre appareil.

## Produit et disponibilité

L’angle commercial visé est la reprise des bordereaux révisés par les PME de second œuvre et les bureaux d’études. Des outils d’import et de chiffrage existent déjà ; Reprise explore un périmètre précis, décrit dans la [note produit](docs/product.md). Aucun chiffre de clients ou de gain de temps n’est revendiqué sans terrain.

Projet de **JD**. Code publié pour consultation ; aucune licence générale de réutilisation n’est accordée à ce stade. Les dépendances conservent leurs propres licences, répertoriées dans [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
