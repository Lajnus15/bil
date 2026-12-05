-- Förvalda ärenden (syften) för tjänsteresor: en rad per ärende, i den ordning användaren valt.
-- Visas i rullgardinslistan för Syfte / ärende i appen (fritt att skriva annat också).
ALTER TABLE vehicle ADD COLUMN purposes TEXT;
